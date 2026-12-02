import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, ResearchDB, useDatabase } from '../src/db/db';
import { createProject, createQuestion, deleteQuestion, updateQuestion } from '../src/db/repo';
import { syncNow } from '../src/sync/engine';
import { generateSyncKey, setSyncSettings } from '../src/sync/settings';
import type { D1Database, D1PreparedStatement, D1Result } from '../worker/d1';
import worker, { handleApi, type Env } from '../worker/index';
import { authenticate } from '../worker/sync';

// ---- 以 Node 內建 SQLite 模擬 D1 ----
function fakeD1(): D1Database {
  const sql = new DatabaseSync(':memory:');
  sql.exec(readFileSync(new URL('../worker/migrations/0001_init.sql', import.meta.url), 'utf8'));
  const prepare = (q: string): D1PreparedStatement => {
    let values: unknown[] = [];
    const st: D1PreparedStatement = {
      bind: (...v) => ((values = v), st),
      all: async <T,>() => ({ results: sql.prepare(q).all(...(values as never[])) as T[], meta: {} }),
      first: async <T,>() => (sql.prepare(q).get(...(values as never[])) as T) ?? null,
      run: async () => ({ results: [], meta: { changes: Number(sql.prepare(q).run(...(values as never[])).changes) } }),
    };
    return st;
  };
  return {
    prepare,
    async batch(stmts) {
      sql.exec('BEGIN');
      try {
        const out: D1Result[] = [];
        for (const s of stmts) out.push(await s.run());
        sql.exec('COMMIT');
        return out;
      } catch (e) {
        sql.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

const KEY = 'test-key-' + 'x'.repeat(30);
let env: Env;
let requests = 0;

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

beforeEach(() => {
  env = { DB: fakeD1(), ASSETS: { fetch: async () => new Response('<html>app</html>') }, SYNC_TOKENS: `antony:${KEY}` };
  requests = 0;
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    requests++;
    return worker.fetch(new Request('https://rc.example.workers.dev' + input, init), env);
  });
  setSyncSettings({ url: '', token: KEY, enabled: true });
});
afterEach(() => vi.unstubAllGlobals());

async function device(name: string) {
  const d = new ResearchDB(name + Math.random());
  await d.open();
  return d;
}
const mtOf = (r: unknown) => (r as { _mt?: number } | undefined)?._mt;
const flush = () => new Promise((r) => setTimeout(r, 20));

describe('同步金鑰', () => {
  it('名稱:金鑰 與 單一金鑰', async () => {
    expect(await authenticate(`Bearer ${KEY}`, `antony:${KEY},other:abc`)).toBe('antony');
    expect(await authenticate('Bearer abc', `antony:${KEY},other:abc`)).toBe('other');
    expect(await authenticate('Bearer solo', 'solo')).toBe('default');
    await expect(authenticate('Bearer wrong', `antony:${KEY}`)).rejects.toMatchObject({ status: 401 });
    await expect(authenticate(null, `antony:${KEY}`)).rejects.toMatchObject({ status: 401 });
    await expect(authenticate(`Bearer ${KEY}`, '')).rejects.toMatchObject({ status: 503 });
  });
  it('API 拒絕錯誤金鑰；非 /api 交給靜態檔', async () => {
    const bad = await handleApi(new Request('https://x/api/sync/status', { headers: { authorization: 'Bearer nope' } }), env);
    expect(bad.status).toBe(401);
    const page = await worker.fetch(new Request('https://x/some/page'), env);
    expect(await page.text()).toContain('app');
  });
  it('只接受白名單資料表', async () => {
    const r = await handleApi(new Request('https://x/api/sync/push', {
      method: 'POST', headers: { authorization: `Bearer ${KEY}` },
      body: JSON.stringify({ records: [{ t: 'users', id: '1', mt: 1, del: false, data: {} }] }),
    }), env);
    expect(r.status).toBe(400);
  });
  it('產生的金鑰夠長且不含冒號', () => {
    const k = generateSyncKey();
    expect(k.length).toBeGreaterThanOrEqual(43);
    expect(k).not.toContain(':');
  });
});

describe('跨裝置同步', () => {
  it('A 建立 → B 收到；B 修改 → A 收到；刪除會同步', async () => {
    const A = await device('A');
    const B = await device('B');

    useDatabase(A);
    const p = await createProject('專案一');
    const q = await createQuestion(p.id, '問題一', 0, 0);
    const r1 = await syncNow();
    expect(r1.pushed).toBeGreaterThanOrEqual(2);

    useDatabase(B);
    await syncNow();
    expect((await B.projects.get(p.id))?.name).toBe('專案一');
    expect((await B.questions.get(q.id))?.text).toBe('問題一');

    // B 修改
    await updateQuestion(q.id, { text: '問題一（B 改過）' });
    await syncNow();

    useDatabase(A);
    await syncNow();
    expect((await A.questions.get(q.id))?.text).toBe('問題一（B 改過）');

    // A 刪除
    await deleteQuestion(q.id);
    await flush();
    expect(await A.tombstones.count()).toBeGreaterThan(0);
    await syncNow();
    expect(await A.tombstones.count()).toBe(0);

    useDatabase(B);
    await syncNow();
    expect(await B.questions.get(q.id)).toBeUndefined();
  });

  it('同一筆兩邊都改：以最後修改者為準', async () => {
    const A = await device('A');
    const B = await device('B');
    useDatabase(A);
    const p = await createProject('P');
    const q = await createQuestion(p.id, '原文', 0, 0);
    await syncNow();
    useDatabase(B);
    await syncNow();

    useDatabase(A);
    await updateQuestion(q.id, { text: 'A 的版本' });
    await new Promise((r) => setTimeout(r, 5));
    useDatabase(B);
    await updateQuestion(q.id, { text: 'B 的版本（較晚）' });

    useDatabase(A);
    await syncNow();
    useDatabase(B);
    await syncNow(); // B 上傳較新版本、下載 A 的較舊版本（不覆蓋）
    expect((await B.questions.get(q.id))?.text).toBe('B 的版本（較晚）');
    useDatabase(A);
    await syncNow();
    expect((await A.questions.get(q.id))?.text).toBe('B 的版本（較晚）');
  });

  it('沒有變更時不重複上傳；套用雲端資料不會被當成本機修改', async () => {
    const A = await device('A');
    const B = await device('B');
    useDatabase(A);
    const p = await createProject('P');
    await syncNow();
    useDatabase(B);
    await syncNow();
    expect(await B.tombstones.count()).toBe(0);
    // 套用的資料保留 A 的修改時間，而不是 B 的本機時間
    expect(mtOf(await B.projects.get(p.id))).toBe(mtOf(await A.projects.get(p.id)));
    // 再同步一次：伺服器不會因為回傳的舊資料而改變
    const before = await (await handleApi(new Request('https://x/api/sync/status', { headers: { authorization: `Bearer ${KEY}` } }), env)).json();
    await syncNow();
    const after = await (await handleApi(new Request('https://x/api/sync/status', { headers: { authorization: `Bearer ${KEY}` } }), env)).json();
    expect(after.seq).toBe(before.seq);
  });

  it('大量資料分批上傳、分頁下載', async () => {
    const A = await device('A');
    const B = await device('B');
    useDatabase(A);
    const p = await createProject('P');
    for (let i = 0; i < 95; i++) await createQuestion(p.id, `Q${i}`, i, 0);
    requests = 0;
    await syncNow();
    expect(requests).toBeGreaterThanOrEqual(3); // 96 筆 → 3 次上傳 + 下載
    useDatabase(B);
    await syncNow();
    expect(await B.questions.where('projectId').equals(p.id).count()).toBe(95);
  });

  it('金鑰錯誤時清楚報錯', async () => {
    useDatabase(await device('A'));
    await expect(syncNow({ url: '', token: 'wrong', enabled: true })).rejects.toThrow(/同步金鑰錯誤/);
  });

  it('網址上沒有同步伺服器（回傳 HTML）時清楚報錯', async () => {
    useDatabase(await device('A'));
    vi.stubGlobal('fetch', async () => new Response('<!doctype html><html></html>', { status: 200 }));
    await expect(syncNow()).rejects.toThrow(/沒有同步伺服器/);
  });
});

it('db 仍可正常使用', async () => {
  useDatabase(await device('Z'));
  const p = await createProject('x');
  expect(mtOf(await db.projects.get(p.id))).toBeGreaterThan(0);
});
