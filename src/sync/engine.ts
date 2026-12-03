// 跨裝置同步：本機（IndexedDB）為主，連線時上傳本機修改、下載雲端修改。
// 衝突以最後修改時間（_mt）為準；刪除以墓碑同步。
import { db, markRemote, SYNC_TABLES, type SyncTable } from '../db/db';
import { apiBase, getSyncSettings, type SyncSettings } from './settings';
import { applyRemotePrefs, hasSecrets, PREFS_ID, PREFS_TABLE, prefsMt, prefsSnapshot, type PrefsSnapshot } from './prefs';

export const PUSH_BATCH = 40;
/** 一次上傳最多帶多少資料（字元），避免請求太大 */
export const PUSH_CHARS = 600_000;
/** 一筆資料的上限（伺服器 D1 單列約 2 MB） */
export const MAX_RECORD_CHARS = 1_800_000;
/** 下載一頁最多幾筆；伺服器出錯時改用較小的頁 */
const PULL_LIMIT = 300;
const PULL_SMALL = 40;

/**
 * 上傳順序：先傳小而重要的（專案、便利貼、答案），文獻段落這種大量的放後面。
 * 每張表各自記住傳到哪裡，傳一批記一批：中途斷掉（關 App、iPad 進背景、網路不穩）下次從斷點接著傳，
 * 不會每次從頭來、也不會讓後面的便利貼永遠排不到。
 */
export const PUSH_ORDER: readonly SyncTable[] = ['projects', 'questions', 'edges', 'answers', 'cards', 'poolEntries', 'papers', 'searchRuns', 'imports', 'chunks', 'modelRuns'];

export const TABLE_LABEL: Record<SyncTable, string> = {
  projects: '專案', questions: '便利貼', edges: '關聯線', answers: '答案', cards: '知識卡', poolEntries: '文獻池',
  papers: '文獻', searchRuns: '檢索紀錄', imports: 'ChatGPT 匯入', chunks: '文獻段落', modelRuns: 'AI 使用紀錄',
};
/** 上傳游標往前重疊的時間，避免漏掉跨越游標時間點才提交的交易 */
const OVERLAP_MS = 5000;

interface Remote {
  t: string;
  id: string;
  mt: number;
  del: boolean;
  data: Record<string, unknown> | null;
  seq?: number;
}

export interface SyncReport {
  pushed: number;
  pulled: number;
  at: number;
  /** 太大而無法同步、略過的資料（例如「文獻：某篇標題」） */
  skipped: string[];
}

export class SyncHttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function api<T>(s: SyncSettings, path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(apiBase(s) + path, {
      ...init,
      headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
    });
  } catch {
    throw new SyncHttpError(0, '無法連線到同步伺服器（離線或網址錯誤）');
  }
  const text = await res.text();
  let body: { error?: string } = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    // 例如本機開發時 /api 不存在，回傳的是 App 的 HTML
    throw new SyncHttpError(res.status, res.ok ? '這個網址沒有同步伺服器，請在設定填入 Cloudflare 上的網址' : `同步伺服器錯誤 ${res.status}`);
  }
  if (!res.ok) throw new SyncHttpError(res.status, body.error ?? `同步伺服器錯誤 ${res.status}`);
  return body as T;
}

const getKV = async <T>(k: string, d: T): Promise<T> => ((await db.kv.get(k))?.v as T) ?? d;
const setKV = (k: string, v: unknown) => db.kv.put({ k, v });

/** 同步伺服器狀態（不需金鑰）：configured＝已有金鑰；claimable＝還沒有，第一台裝置可以直接開啟 */
export async function syncHealth(s = getSyncSettings()) {
  return api<{ ok: boolean; syncConfigured: boolean; claimable?: boolean }>({ ...s, token: '' }, '/api/health');
}

/** 第一台裝置：把同步金鑰登記到網站（伺服器只存雜湊） */
export async function claimSync(s = getSyncSettings()) {
  return api<{ user: string }>(s, '/api/sync/claim', { method: 'POST', body: '{}' });
}

export async function serverStatus(s = getSyncSettings()) {
  return api<{ user: string; records: number; seq: number }>(s, '/api/sync/status');
}

/** 設定與刪除墓碑（量少，每次先傳） */
async function prefsAndStones(withPrefs: boolean, withSecrets: boolean): Promise<{ recs: Remote[]; stoneKeys: string[] }> {
  const recs: Remote[] = [];
  if (withPrefs) {
    // 設定：改過才上傳；第一次同步時，有填金鑰就上傳（時間設很舊，雲端若有較新的會保留雲端的）
    const full = prefsSnapshot(true);
    const snap = withSecrets ? full : prefsSnapshot(false);
    const hasAny = !!(full.ai.gemini.apiKey || full.sources.ncbiApiKey || full.grabit.token);
    const mt = prefsMt();
    const first = !(await getKV('sync.prefsPushed', false));
    // 不同步金鑰、但雲端可能還留著舊版上傳的金鑰：用一份沒有金鑰的設定蓋掉一次
    const scrub = !withSecrets && !(await getKV('sync.secretsScrubbed', false));
    // 已經上傳過或從雲端套用的版本不再上傳
    // 時間只比這台的設定新一點：別台裝置改過的較新設定仍以雲端為準，不會被蓋掉
    if (scrub) recs.push({ t: PREFS_TABLE, id: PREFS_ID, mt: mt + 1, del: false, data: snap as unknown as Record<string, unknown> });
    else if ((mt > (await getKV('sync.prefsMt', 0)) && mt > 0) || (first && hasAny)) recs.push({ t: PREFS_TABLE, id: PREFS_ID, mt: mt || 1, del: false, data: snap as unknown as Record<string, unknown> });
  }
  const stones = await db.tombstones.toArray();
  for (const s of stones) recs.push({ t: s.t, id: s.id, mt: s.mt, del: true, data: null });
  return { recs, stoneKeys: stones.map((s) => s.key) };
}

/** 把資料切成每批最多 PUSH_BATCH 筆、PUSH_CHARS 字元 */
function batches(recs: { rec: Remote; size: number }[]): { rec: Remote; size: number }[][] {
  const out: { rec: Remote; size: number }[][] = [];
  let cur: { rec: Remote; size: number }[] = [];
  let chars = 0;
  for (const r of recs) {
    if (cur.length && (cur.length >= PUSH_BATCH || chars + r.size > PUSH_CHARS)) {
      out.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(r);
    chars += r.size;
  }
  if (cur.length) out.push(cur);
  return out;
}

const describeRec = (r: Remote) => {
  const d = r.data as { title?: string; text?: string; name?: string } | null;
  const name = d?.title ?? d?.name ?? d?.text ?? r.id;
  return `${TABLE_LABEL[r.t as SyncTable] ?? r.t}：${String(name).slice(0, 30)}`;
};

/** 上傳一張表上次之後的修改；每傳完一批就記下進度 */
async function pushTable(s: SyncSettings, t: SyncTable, t0: number, skipped: string[]): Promise<number> {
  const key = `sync.push.${t}`;
  // 還沒有這張表的進度（剛更新到這個版本）：從頭檢查一次，補上之前沒傳成功的資料；伺服器已有的會略過不重寫
  // partial：上次傳到一半，從最後傳成功的那筆接著傳（同一時間的那幾筆重傳也沒關係）；
  // 傳完整張表時往前重疊幾秒，避免漏掉剛好跨過游標時間才提交的修改
  const cursor = await getKV<{ mt: number; partial: boolean } | number>(key, 0);
  const { mt: cMt, partial } = typeof cursor === 'number' ? { mt: cursor, partial: false } : cursor;
  const from = partial ? cMt : cMt ? cMt - OVERLAP_MS : 0;
  const rows = (await db.table(t).where('_mt').aboveOrEqual(from).sortBy('_mt')) as (Record<string, unknown> & { id: string; _mt: number })[];
  const recs: { rec: Remote; size: number }[] = [];
  for (const r of rows) {
    const { _mt, ...data } = r;
    const rec: Remote = { t, id: r.id, mt: _mt, del: false, data };
    const size = JSON.stringify(data).length;
    // 單筆太大，伺服器存不下：略過並告訴使用者，不要卡住後面的資料
    if (size > MAX_RECORD_CHARS) skipped.push(describeRec(rec));
    else recs.push({ rec, size });
  }
  for (const b of batches(recs)) {
    try {
      await api(s, '/api/sync/push', { method: 'POST', body: JSON.stringify({ records: b.map((x) => x.rec) }) });
    } catch (e) {
      if (!(e instanceof SyncHttpError && e.status === 413) || b.length === 1) {
        if (e instanceof SyncHttpError && e.status === 413) {
          skipped.push(describeRec(b[0].rec));
          continue;
        }
        throw new SyncHttpError(e instanceof SyncHttpError ? e.status : 0, `上傳「${TABLE_LABEL[t]}」時失敗：${(e as Error).message}`);
      }
      // 這一批被伺服器嫌太大：一筆一筆重傳，只略過真的太大的那幾筆
      for (const x of b) {
        try {
          await api(s, '/api/sync/push', { method: 'POST', body: JSON.stringify({ records: [x.rec] }) });
        } catch (e2) {
          if (e2 instanceof SyncHttpError && e2.status === 413) skipped.push(describeRec(x.rec));
          else throw new SyncHttpError(e2 instanceof SyncHttpError ? e2.status : 0, `上傳「${TABLE_LABEL[t]}」時失敗：${(e2 as Error).message}`);
        }
      }
    }
    await setKV(key, { mt: b[b.length - 1].rec.mt, partial: true });
  }
  await setKV(key, { mt: Math.max(t0, recs.length ? recs[recs.length - 1].rec.mt : 0), partial: false });
  return recs.length;
}

/** 套用雲端變更：本機較新的不覆蓋 */
async function applyRemote(recs: Remote[], withPrefs: boolean, withSecrets: boolean): Promise<number> {
  let prefsApplied = 0;
  for (const r of recs) {
    if (r.t === PREFS_TABLE && r.id === PREFS_ID && withPrefs && !r.del) {
      // 雲端這份設定帶著金鑰，但這台設定成不同步金鑰：下次上傳時清掉
      if (!withSecrets && hasSecrets(r.data as Partial<PrefsSnapshot> | null)) await setKV('sync.secretsScrubbed', false);
      if (applyRemotePrefs(r.data as Partial<PrefsSnapshot> | null, r.mt)) {
        prefsApplied++;
        await setKV('sync.prefsMt', r.mt);
      }
    }
  }
  const valid = recs.filter((r) => (SYNC_TABLES as readonly string[]).includes(r.t));
  if (!valid.length) return prefsApplied;
  let applied = 0;
  await db.transaction('rw', [...SYNC_TABLES.map((t) => db.table(t)), db.tombstones], async (tx) => {
    markRemote(tx);
    for (const r of valid) {
      const table = db.table(r.t as SyncTable);
      const local = (await table.get(r.id)) as { _mt?: number } | undefined;
      if (local && (local._mt ?? 0) > r.mt) continue;
      const stone = await db.tombstones.get(`${r.t}:${r.id}`);
      if (stone && stone.mt > r.mt) continue;
      if (r.del) {
        if (local) await table.delete(r.id);
      } else if (r.data) {
        await table.put({ ...r.data, id: r.id, _mt: r.mt });
        if (stone) await db.tombstones.delete(stone.key);
      }
      applied++;
    }
  });
  return applied + prefsApplied;
}

let running: Promise<SyncReport> | null = null;
let queued: Promise<SyncReport> | null = null;

/** 執行一次完整同步。同時只跑一個；進行中又被要求時，結束後再跑一次（涵蓋期間的新修改） */
export function syncNow(s = getSyncSettings()): Promise<SyncReport> {
  if (!s.token) return Promise.reject(new Error('尚未設定同步金鑰'));
  if (!running) {
    running = doSync(s).finally(() => {
      running = null;
    });
    return running;
  }
  queued ??= running
    .catch(() => undefined)
    .then(() => {
      queued = null;
      return syncNow(s);
    });
  return queued;
}

async function doSync(s: SyncSettings): Promise<SyncReport> {
  // 換了伺服器或金鑰 → 重新完整上傳與下載
  const ident = `${apiBase(s)}|${s.token.slice(0, 8)}`;
  if ((await getKV('sync.ident', '')) !== ident) {
    await setKV('sync.ident', ident);
    await setKV('sync.lastPush', 0);
    for (const t of PUSH_ORDER) await setKV(`sync.push.${t}`, 0);
    await setKV('sync.pullSeq', 0);
    await setKV('sync.prefsPushed', false);
    await setKV('sync.prefsMt', 0);
    await setKV('sync.secretsScrubbed', false);
  }
  const withPrefs = s.prefs !== false;
  const withSecrets = withPrefs && s.secrets === true;

  // 1. 上傳：設定與刪除先傳，再依 PUSH_ORDER 一張表一張表傳
  const t0 = Date.now();
  const skipped: string[] = [];
  const { recs, stoneKeys } = await prefsAndStones(withPrefs, withSecrets);
  for (let i = 0; i < recs.length; i += PUSH_BATCH) {
    await api(s, '/api/sync/push', { method: 'POST', body: JSON.stringify({ records: recs.slice(i, i + PUSH_BATCH) }) });
  }
  await db.tombstones.bulkDelete(stoneKeys);
  if (withPrefs) {
    await setKV('sync.prefsPushed', true);
    const p = recs.find((r) => r.t === PREFS_TABLE);
    if (p) await setKV('sync.prefsMt', p.mt);
    await setKV('sync.secretsScrubbed', !withSecrets);
  }
  let pushed = recs.length;
  for (const t of PUSH_ORDER) pushed += await pushTable(s, t, t0, skipped);
  await setKV('sync.lastPush', t0);

  // 2. 下載
  let since = await getKV('sync.pullSeq', 0);
  let pulled = 0;
  for (;;) {
    let page: { records: Remote[]; next: number; more: boolean };
    try {
      page = await api(s, `/api/sync/pull?since=${since}&limit=${PULL_LIMIT}`);
    } catch (e) {
      // 伺服器處理不了這麼大的一頁（例如免費方案的 CPU 限制）：改用小頁再試一次
      if (!(e instanceof SyncHttpError && e.status >= 500)) throw e;
      try {
        page = await api(s, `/api/sync/pull?since=${since}&limit=${PULL_SMALL}`);
      } catch (e2) {
        throw new SyncHttpError(e2 instanceof SyncHttpError ? e2.status : 0, `下載時失敗：${(e2 as Error).message}`);
      }
    }
    pulled += await applyRemote(page.records, withPrefs, withSecrets);
    since = page.next;
    await setKV('sync.pullSeq', since);
    if (!page.more) break;
  }
  const at = Date.now();
  await setKV('sync.lastAt', at);
  return { pushed, pulled, at, skipped };
}

export const lastSyncAt = () => getKV<number | null>('sync.lastAt', null);
