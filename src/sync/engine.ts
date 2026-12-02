// 跨裝置同步：本機（IndexedDB）為主，連線時上傳本機修改、下載雲端修改。
// 衝突以最後修改時間（_mt）為準；刪除以墓碑同步。
import { db, markRemote, SYNC_TABLES, type SyncTable } from '../db/db';
import { apiBase, getSyncSettings, type SyncSettings } from './settings';
import { applyRemotePrefs, hasSecrets, PREFS_ID, PREFS_TABLE, prefsMt, prefsSnapshot, type PrefsSnapshot } from './prefs';

export const PUSH_BATCH = 40;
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

/** 收集上次上傳後的本機修改 */
async function localChanges(since: number, withPrefs: boolean, withSecrets: boolean): Promise<{ recs: Remote[]; stoneKeys: string[] }> {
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
  for (const t of SYNC_TABLES) {
    const rows = (await db.table(t).where('_mt').above(since).toArray()) as (Record<string, unknown> & { id: string; _mt: number })[];
    for (const r of rows) {
      const { _mt, ...data } = r;
      recs.push({ t, id: r.id, mt: _mt, del: false, data });
    }
  }
  const stones = await db.tombstones.toArray();
  for (const s of stones) recs.push({ t: s.t, id: s.id, mt: s.mt, del: true, data: null });
  return { recs, stoneKeys: stones.map((s) => s.key) };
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
    await setKV('sync.pullSeq', 0);
    await setKV('sync.prefsPushed', false);
    await setKV('sync.prefsMt', 0);
    await setKV('sync.secretsScrubbed', false);
  }
  const withPrefs = s.prefs !== false;
  const withSecrets = withPrefs && s.secrets === true;

  // 1. 上傳
  const t0 = Date.now();
  const lastPush = await getKV('sync.lastPush', 0);
  const { recs, stoneKeys } = await localChanges(lastPush ? lastPush - OVERLAP_MS : 0, withPrefs, withSecrets);
  for (let i = 0; i < recs.length; i += PUSH_BATCH) {
    await api(s, '/api/sync/push', { method: 'POST', body: JSON.stringify({ records: recs.slice(i, i + PUSH_BATCH) }) });
  }
  await db.tombstones.bulkDelete(stoneKeys);
  await setKV('sync.lastPush', t0);
  if (withPrefs) {
    await setKV('sync.prefsPushed', true);
    const p = recs.find((r) => r.t === PREFS_TABLE);
    if (p) await setKV('sync.prefsMt', p.mt);
    await setKV('sync.secretsScrubbed', !withSecrets);
  }

  // 2. 下載
  let since = await getKV('sync.pullSeq', 0);
  let pulled = 0;
  for (;;) {
    const page = await api<{ records: Remote[]; next: number; more: boolean }>(s, `/api/sync/pull?since=${since}`);
    pulled += await applyRemote(page.records, withPrefs, withSecrets);
    since = page.next;
    await setKV('sync.pullSeq', since);
    if (!page.more) break;
  }
  const at = Date.now();
  await setKV('sync.lastAt', at);
  return { pushed: recs.length, pulled, at };
}

export const lastSyncAt = () => getKV<number | null>('sync.lastAt', null);
