import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, ResearchDB, useDatabase } from '../src/db/db';
import { createProject, createQuestion, deleteQuestion, updateQuestion } from '../src/db/repo';
import { claimSync, PUSH_ORDER, syncHealth, syncNow } from '../src/sync/engine';
import { SYNC_TABLES } from '../src/db/db';
import { MAX_PULL_CHARS } from '../worker/sync';
import { consumeSyncLink, syncLink } from '../src/sync/link';
import { getSyncSettings } from '../src/sync/settings';
import { generateSyncKey, setSyncSettings } from '../src/sync/settings';
import { getAISettings, setAISettings } from '../src/ai/settings';
import { getActiveProvider, setActiveProvider } from '../src/ai/registry';
import { getGrabitSettings, setGrabitSettings } from '../src/sources/grabit';
import type { D1Database, D1PreparedStatement, D1Result } from '../worker/d1';
import worker, { handleApi, type Env } from '../worker/index';
import { authenticate } from '../worker/sync';

// ---- 以 Node 內建 SQLite 模擬 D1 ----
function fakeD1(): D1Database {
  const sql = new DatabaseSync(':memory:');
  for (const f of ['0001_init.sql', '0002_sync_keys.sql']) sql.exec(readFileSync(new URL('../worker/migrations/' + f, import.meta.url), 'utf8'));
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

describe('一鍵開啟同步（不用到 Cloudflare 設祕密變數）', () => {
  it('第一台裝置登記金鑰；別人的金鑰登記不了；登記後可以同步', async () => {
    env.SYNC_TOKENS = undefined;
    expect(await syncHealth()).toMatchObject({ syncConfigured: false, claimable: true });
    const mine = generateSyncKey();
    await expect(claimSync({ url: '', token: 'short', enabled: true })).rejects.toMatchObject({ status: 400 });
    expect(await claimSync({ url: '', token: mine, enabled: true })).toEqual({ user: 'default' });
    expect(await claimSync({ url: '', token: mine, enabled: true })).toEqual({ user: 'default' }); // 重按沒關係
    await expect(claimSync({ url: '', token: generateSyncKey(), enabled: true })).rejects.toMatchObject({ status: 409 });
    expect(await syncHealth()).toMatchObject({ syncConfigured: true, claimable: false });
    expect(await authenticate(`Bearer ${mine}`, undefined, env.DB)).toBe('default');
    await expect(authenticate(`Bearer ${KEY}`, undefined, env.DB)).rejects.toMatchObject({ status: 401 });

    useDatabase(await device('A'));
    setSyncSettings({ url: '', token: mine, enabled: true });
    await createProject('一鍵同步');
    expect((await syncNow()).pushed).toBeGreaterThanOrEqual(1);
  });
  it('有設 SYNC_TOKENS 時不能登記', async () => {
    await expect(claimSync({ url: '', token: generateSyncKey(), enabled: true })).rejects.toMatchObject({ status: 409 });
    expect(await syncHealth()).toMatchObject({ syncConfigured: true, claimable: false });
  });
  it('打開「給其他裝置的連結」就自動開啟同步，並把金鑰從網址列清掉', () => {
    const k = generateSyncKey();
    const loc = { origin: 'https://rc.example', pathname: '/', search: '', hash: '' };
    vi.stubGlobal('location', loc);
    vi.stubGlobal('history', { replaceState: (_a: unknown, _b: string, url: string) => { loc.hash = url.includes('#') ? url.slice(url.indexOf('#')) : ''; } });
    const link = syncLink(k);
    expect(link).toBe(`https://rc.example/#sync=${encodeURIComponent(k)}`);
    setSyncSettings({ url: '', token: '', enabled: false });
    loc.hash = link.slice(link.indexOf('#'));
    expect(consumeSyncLink(() => true)).toBe(true);
    expect(loc.hash).toBe('');
    expect(getSyncSettings()).toMatchObject({ token: k, enabled: true, prefs: true });
    // 已經用另一把金鑰、使用者按取消：不改
    loc.hash = '#sync=' + generateSyncKey();
    expect(consumeSyncLink(() => false)).toBe(false);
    expect(getSyncSettings().token).toBe(k);
  });
});

describe('跨裝置同步', () => {
  it('第二台裝置原本就有自己的專案：開同步後兩邊的專案都保留、合在一起', async () => {
    const work = await device('work');
    const home = await device('home');
    useDatabase(work);
    const pw = await createProject('公司做的');
    await createQuestion(pw.id, '公司的問題', 0, 0);
    await syncNow();

    // 家裡的電腦還沒開同步就先做了專案
    useDatabase(home);
    setSyncSettings({ url: '', token: '', enabled: false });
    const ph = await createProject('家裡做的');
    await createQuestion(ph.id, '家裡的問題', 0, 0);
    setSyncSettings({ url: '', token: KEY, enabled: true });
    await syncNow();
    expect((await home.projects.toArray()).map((p) => p.name).sort()).toEqual(['公司做的', '家裡做的']);
    expect(await home.questions.count()).toBe(2);

    useDatabase(work);
    await syncNow();
    expect((await work.projects.toArray()).map((p) => p.name).sort()).toEqual(['公司做的', '家裡做的']);
  });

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

  it('上傳順序涵蓋所有同步的資料表', () => {
    expect([...PUSH_ORDER].sort()).toEqual([...SYNC_TABLES].sort());
  });

  /** 一個有文獻段落的專案：段落很多，排在便利貼後面上傳 */
  async function bigProject() {
    const p = await createProject('大專案');
    for (let i = 0; i < 5; i++) await createQuestion(p.id, `Q${i}`, i, 0);
    const now = Date.now();
    await db.papers.add({ id: 'paper1', ownerId: 'local', createdAt: now, updatedAt: now, title: '一篇文獻' } as never);
    await db.chunks.bulkAdd(Array.from({ length: 200 }, (_, i) => ({ id: `c${i}`, paperId: 'paper1', section: 'body', ordinal: i, text: 'x'.repeat(500), page: null, xmlParagraphId: null, textHash: `h${i}` })) as never);
    return p;
  }

  it('上傳到一半斷掉：便利貼已經先傳上去，下次從斷點接著傳，不重頭來', async () => {
    const A = await device('A');
    const B = await device('B');
    useDatabase(A);
    const p = await bigProject();
    // 文獻段落傳了一批之後就斷線（例如 iPad 進背景）
    let chunkPushes = 0;
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (input.includes('/push') && String(init?.body).includes('"t":"chunks"') && ++chunkPushes > 1) throw new TypeError('network down');
      return real(input, init);
    });
    await expect(syncNow()).rejects.toThrow(/上傳「文獻段落」時失敗/);
    vi.stubGlobal('fetch', real);

    // 另一台已經看得到便利貼和文獻
    useDatabase(B);
    await syncNow();
    expect(await B.questions.where('projectId').equals(p.id).count()).toBe(5);
    expect(await B.papers.count()).toBe(1);

    // A 再同步：只傳剩下的段落
    useDatabase(A);
    let pushed = 0;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (input.includes('/push')) pushed += (JSON.parse(String(init?.body)).records as { t: string }[]).filter((r) => r.t === 'chunks').length;
      return real(input, init);
    });
    await syncNow();
    vi.stubGlobal('fetch', real);
    expect(pushed).toBeLessThanOrEqual(161); // 已經傳過的那一批不再傳
    useDatabase(B);
    await syncNow();
    expect(await B.chunks.count()).toBe(200);
  });

  it('太大存不下的資料略過並告訴使用者，其他資料照常同步', async () => {
    const A = await device('A');
    const B = await device('B');
    useDatabase(A);
    const p = await createProject('P');
    await createQuestion(p.id, '正常的便利貼', 0, 0);
    const now = Date.now();
    await db.papers.add({ id: 'huge', ownerId: 'local', createdAt: now, updatedAt: now, title: '超大文獻', abstract: 'y'.repeat(2_000_000) } as never);
    const r = await syncNow();
    expect(r.skipped).toEqual(['文獻：超大文獻']);
    useDatabase(B);
    await syncNow();
    expect(await B.questions.count()).toBe(1);
    expect(await B.papers.count()).toBe(0);
  });

  it('下載一頁的資料量有上限，大量資料分成多頁', async () => {
    const A = await device('A');
    const B = await device('B');
    useDatabase(A);
    const now = Date.now();
    // 每篇約 300 KB：一頁塞不下全部
    await db.papers.bulkAdd(Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, ownerId: 'local', createdAt: now, updatedAt: now, title: `T${i}`, abstract: 'z'.repeat(300_000) })) as never);
    await syncNow();
    useDatabase(B);
    let pulls = 0;
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (input.includes('/pull')) {
        pulls++;
        const res = await real(input, init);
        const text = await res.clone().text();
        expect(text.length).toBeLessThan(MAX_PULL_CHARS + 400_000);
        return res;
      }
      return real(input, init);
    });
    await syncNow();
    vi.stubGlobal('fetch', real);
    expect(pulls).toBeGreaterThanOrEqual(3);
    expect(await B.papers.count()).toBe(8);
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

describe('同步 API 金鑰與設定', () => {
  // 每台裝置有自己的 localStorage
  const storages = new Map<string, ReturnType<typeof memoryStorage>>();
  const on = (name: string, d: ResearchDB, secrets = true) => {
    if (!storages.has(name)) {
      storages.set(name, memoryStorage());
      vi.stubGlobal('localStorage', storages.get(name));
      setSyncSettings({ url: '', token: KEY, enabled: true, secrets });
    }
    vi.stubGlobal('localStorage', storages.get(name));
    useDatabase(d);
  };
  beforeEach(() => storages.clear());

  it('A 填的 Gemini 與 Grabit 金鑰，B 貼上同步金鑰後自動帶入；B 改了 A 也收到', async () => {
    const A = await device('A');
    const B = await device('B');
    on('A', A);
    setAISettings({ ...getAISettings(), gemini: { apiKey: 'AIza-test', model: 'gemini-2.5-flash', rpm: 8 } });
    setActiveProvider('gemini');
    setGrabitSettings({ url: 'https://grabit.example.dev', token: 'gbt_abc', folder: '' });
    await syncNow();

    on('B', B);
    expect(getAISettings().gemini.apiKey).toBe('');
    await syncNow();
    expect(getAISettings().gemini.apiKey).toBe('AIza-test');
    expect(getActiveProvider().id).toBe('gemini');
    expect(getGrabitSettings().token).toBe('gbt_abc');
    // 套用雲端設定不會被當成本機修改再傳回去
    const again = await syncNow();
    expect(again.pushed).toBe(0);

    setAISettings({ ...getAISettings(), gemini: { ...getAISettings().gemini, model: 'gemini-2.5-pro' } });
    await syncNow();
    on('A', A);
    await syncNow();
    expect(getAISettings().gemini.model).toBe('gemini-2.5-pro');
  });

  it('改功能前就填好的金鑰，第一次同步也會上傳；沒填金鑰的新裝置不會蓋掉雲端', async () => {
    const A = await device('A');
    const B = await device('B');
    on('A', A);
    localStorage.setItem('rc.ai', JSON.stringify({ gemini: { apiKey: 'AIza-old' } })); // 直接寫入，模擬舊版存的
    await syncNow();
    on('B', B);
    await syncNow();
    expect(getAISettings().gemini.apiKey).toBe('AIza-old');
  });

  it('預設不同步金鑰：設定照樣同步，金鑰不上傳，也不會清掉對方自己填的金鑰', async () => {
    const A = await device('A');
    const B = await device('B');
    on('B', B, false);
    setAISettings({ ...getAISettings(), gemini: { apiKey: 'AIza-B', model: 'gemini-2.5-flash', rpm: 8 } });
    on('A', A, false);
    setAISettings({ ...getAISettings(), gemini: { apiKey: 'AIza-A', model: 'gemini-2.5-pro', rpm: 8 } });
    setGrabitSettings({ url: 'https://grabit.example.dev', token: 'gbt_A', folder: '' });
    await syncNow();
    on('B', B);
    await syncNow();
    expect(getAISettings().gemini.model).toBe('gemini-2.5-pro');
    expect(getAISettings().gemini.apiKey).toBe('AIza-B');
    expect(getGrabitSettings().url).toBe('https://grabit.example.dev');
    expect(getGrabitSettings().token).toBe('');
  });

  it('之前同步過金鑰、現在關掉：雲端的金鑰會被清掉，新裝置拿不到', async () => {
    const A = await device('A');
    const C = await device('C');
    on('A', A, true);
    setAISettings({ ...getAISettings(), gemini: { apiKey: 'AIza-old', model: 'gemini-2.5-flash', rpm: 8 } });
    await syncNow();
    setSyncSettings({ ...getSyncSettings(), secrets: false });
    await syncNow();
    expect(getAISettings().gemini.apiKey).toBe('AIza-old'); // 自己的不受影響
    on('C', C, true);
    await syncNow();
    expect(getAISettings().gemini.apiKey).toBe('');
    expect(getAISettings().gemini.model).toBe('gemini-2.5-flash');
  });

  it('關掉「一併同步」時不上傳也不套用', async () => {
    const A = await device('A');
    const B = await device('B');
    on('A', A);
    setSyncSettings({ url: '', token: KEY, enabled: true, prefs: false });
    setAISettings({ ...getAISettings(), gemini: { apiKey: 'AIza-private', model: 'm', rpm: 8 } });
    await syncNow();
    on('B', B);
    await syncNow();
    expect(getAISettings().gemini.apiKey).toBe('');
  });
});

it('db 仍可正常使用', async () => {
  useDatabase(await device('Z'));
  const p = await createProject('x');
  expect(mtOf(await db.projects.get(p.id))).toBeGreaterThan(0);
});
