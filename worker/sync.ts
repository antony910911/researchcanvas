// 同步 API：以同步金鑰辨識使用者；以最後修改時間（last-write-wins）合併；刪除以墓碑同步
import type { D1Database } from './d1';

/** 允許同步的本機資料表（與 src/db/db.ts 一致） */
export const SYNC_TABLES = [
  'projects', 'searchRuns', 'papers', 'chunks', 'poolEntries', 'questions', 'answers', 'edges', 'modelRuns', 'imports', 'cards',
  // 設定（API 金鑰等），只有一筆 id = prefs
  'settings',
] as const;

/** 每次上傳最多幾筆（D1 免費層每次呼叫的查詢數有限） */
export const MAX_PUSH = 40;
export const MAX_PULL = 300;
/** 單筆資料大小上限（D1 單列約 2 MB） */
const MAX_DATA = 1_900_000;

export interface SyncRecord {
  t: string;
  id: string;
  mt: number;
  del: boolean;
  data: unknown | null;
}

export class SyncError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function sha256(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}
function sameBytes(a: Uint8Array, b: Uint8Array) {
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.min(a.length, b.length); i++) d |= a[i] ^ b[i];
  return d === 0;
}

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const bearer = (h: string | null) => h?.match(/^Bearer\s+(.+)$/i)?.[1].trim() ?? null;
/** 同步金鑰至少要這麼長（App 產生的是 43 字元） */
const MIN_KEY = 32;

/** 網站上登記過的同步金鑰（沒設 SYNC_TOKENS 時用） */
async function claimedKeys(db: D1Database): Promise<{ name: string; hash: string }[]> {
  try {
    return (await db.prepare('SELECT name, hash FROM sync_keys').all<{ name: string; hash: string }>()).results;
  } catch {
    return []; // 資料表還沒建立（migration 還沒套用）
  }
}

/** 同步設定狀態：configured＝已經可以同步；claimable＝還沒有任何金鑰，第一台裝置可以直接登記 */
export async function syncSetupState(db: D1Database, tokens: string | undefined) {
  if (tokens?.trim()) return { configured: true, claimable: false };
  const n = (await claimedKeys(db)).length;
  return { configured: n > 0, claimable: n === 0 };
}

/**
 * 第一台裝置登記同步金鑰（只存 SHA-256 雜湊）。已經有金鑰時，只有同一把金鑰會成功（重按不會出錯）。
 * 有設 SYNC_TOKENS 時不使用這個方式。
 */
export async function claim(db: D1Database, authHeader: string | null, tokens: string | undefined) {
  if (tokens?.trim()) throw new SyncError(409, '這個網站已經在 Cloudflare 設定了同步金鑰，請貼上那把金鑰');
  const key = bearer(authHeader);
  if (!key || key.length < MIN_KEY) throw new SyncError(400, '同步金鑰太短');
  const hash = hex(await sha256(key));
  await db
    .prepare('INSERT INTO sync_keys (name, hash, created) SELECT ?1, ?2, ?3 WHERE NOT EXISTS (SELECT 1 FROM sync_keys)')
    .bind('default', hash, Date.now())
    .run();
  const keys = await claimedKeys(db);
  if (!keys.some((k) => k.hash === hash)) throw new SyncError(409, '這個網站已經在別台裝置開過同步了：請到那台裝置的「設定 → 跨裝置同步」按「複製連結給其他裝置」');
  return { user: 'default' };
}

/**
 * 驗證同步金鑰，回傳使用者名稱；金鑰錯誤時丟出 401。
 * 有 SYNC_TOKENS（格式「名稱:金鑰」以逗號分隔，或只有一把金鑰＝default）時以它為準；沒有時用網站上登記的金鑰。
 */
export async function authenticate(authHeader: string | null, tokens: string | undefined, db?: D1Database): Promise<string> {
  const raw = bearer(authHeader);
  if (!tokens?.trim()) {
    const keys = db ? await claimedKeys(db) : [];
    if (!keys.length) throw new SyncError(503, '這個網站還沒開啟同步：請到「設定 → 跨裝置同步」按「在這台裝置開啟同步」');
    if (!raw) throw new SyncError(401, '缺少同步金鑰');
    const given = hex(await sha256(raw));
    let user: string | null = null;
    for (const k of keys) if (k.hash.length === given.length && sameBytes(new TextEncoder().encode(k.hash), new TextEncoder().encode(given))) user = k.name;
    if (!user) throw new SyncError(401, '同步金鑰錯誤');
    return user;
  }
  if (!raw) throw new SyncError(401, '缺少同步金鑰');
  const given = await sha256(raw);
  let user: string | null = null;
  for (const entry of tokens.split(',').map((s) => s.trim()).filter(Boolean)) {
    const i = entry.indexOf(':');
    const [name, key] = i > 0 ? [entry.slice(0, i).trim(), entry.slice(i + 1).trim()] : ['default', entry];
    if (!key) continue;
    if (sameBytes(given, await sha256(key))) user = name; // 不提早結束，避免時間差洩漏
  }
  if (!user) throw new SyncError(401, '同步金鑰錯誤');
  return user;
}

function validate(r: unknown): SyncRecord {
  const x = r as Partial<SyncRecord>;
  if (!x || typeof x !== 'object') throw new SyncError(400, '資料格式錯誤');
  if (!(SYNC_TABLES as readonly string[]).includes(String(x.t))) throw new SyncError(400, `未知的資料表：${String(x.t)}`);
  if (typeof x.id !== 'string' || !x.id || x.id.length > 200) throw new SyncError(400, 'id 錯誤');
  if (typeof x.mt !== 'number' || !Number.isFinite(x.mt)) throw new SyncError(400, 'mt 錯誤');
  return { t: x.t!, id: x.id, mt: Math.trunc(x.mt), del: !!x.del, data: x.del ? null : x.data ?? null };
}

const UPSERT = `INSERT OR REPLACE INTO records (user, tbl, id, mt, del, data)
SELECT ?1, ?2, ?3, ?4, ?5, ?6
WHERE NOT EXISTS (SELECT 1 FROM records WHERE user = ?1 AND tbl = ?2 AND id = ?3 AND mt >= ?4)`;

/** 上傳：較新的才寫入；回傳寫入與略過（伺服器已有較新版本）的筆數 */
export async function push(db: D1Database, user: string, body: unknown) {
  const list = (body as { records?: unknown[] })?.records;
  if (!Array.isArray(list)) throw new SyncError(400, '缺少 records');
  if (list.length > MAX_PUSH) throw new SyncError(413, `一次最多上傳 ${MAX_PUSH} 筆`);
  const recs = list.map(validate);
  if (!recs.length) return { stored: 0, skipped: 0 };
  const stmts = recs.map((r) => {
    const data = r.del ? null : JSON.stringify(r.data);
    if (data && data.length > MAX_DATA) throw new SyncError(413, `資料過大：${r.t}/${r.id}`);
    return db.prepare(UPSERT).bind(user, r.t, r.id, r.mt, r.del ? 1 : 0, data);
  });
  const results = await db.batch(stmts);
  const stored = results.filter((x) => (x.meta.changes ?? 0) > 0).length;
  return { stored, skipped: recs.length - stored };
}

interface Row {
  seq: number;
  tbl: string;
  id: string;
  mt: number;
  del: number;
  data: string | null;
}

/** 一頁下載最多帶多少資料（字元）：太大的回應會讓免費方案的 Worker 超過 CPU 或記憶體限制而失敗 */
export const MAX_PULL_CHARS = 1_000_000;

/**
 * 下載：回傳伺服器序號大於 since 的變更（JSON 字串）。
 * 存的 data 本來就是 JSON，直接接進回應，不再解析一次再轉回字串（省 Worker 的 CPU）。
 * 一頁的資料量超過 MAX_PULL_CHARS 就先停（至少一筆），more = true 讓 App 接著要下一頁。
 */
export async function pull(db: D1Database, user: string, since: number, limit = MAX_PULL): Promise<string> {
  const n = Math.min(Math.max(1, limit), MAX_PULL);
  const { results } = await db
    .prepare('SELECT seq, tbl, id, mt, del, data FROM records WHERE user = ?1 AND seq > ?2 ORDER BY seq LIMIT ?3')
    .bind(user, since, n)
    .all<Row>();
  const parts: string[] = [];
  let chars = 0;
  let next = since;
  for (const r of results) {
    if (parts.length && chars + (r.data?.length ?? 0) > MAX_PULL_CHARS) break;
    chars += r.data?.length ?? 0;
    parts.push(`{"t":${JSON.stringify(r.tbl)},"id":${JSON.stringify(r.id)},"mt":${r.mt},"del":${r.del ? 'true' : 'false'},"data":${r.data ?? 'null'},"seq":${r.seq}}`);
    next = r.seq;
  }
  const more = parts.length < results.length || results.length === n;
  return `{"records":[${parts.join(',')}],"next":${next},"more":${more}}`;
}

export async function status(db: D1Database, user: string) {
  const row = await db
    .prepare('SELECT COUNT(*) AS n, COALESCE(MAX(seq), 0) AS seq, SUM(del = 0) AS live FROM records WHERE user = ?1')
    .bind(user)
    .first<{ n: number; seq: number; live: number | null }>();
  return { user, records: row?.live ?? 0, seq: row?.seq ?? 0 };
}
