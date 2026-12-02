// Grabit（自架的檔案庫）對外 API 客戶端：用成員自己的金鑰（gbt_…）查詢、下載、存入檔案。
// 金鑰只存在這個瀏覽器，只會送到你填的 Grabit 網址。API 說明：grabit 專案的 docs/external-api.md
import { touchPrefs } from '../sync/prefsClock';

export interface GrabitSettings {
  /** 例如 https://grabit.xxx.workers.dev */
  url: string;
  token: string;
  /** 存到 Grabit 時放的資料夾（選填，不填就照 Grabit 的規則） */
  folder: string;
  /** 存到哪個雲端空間（Grabit 的空間 id；null＝照 Grabit 的設定） */
  storage?: number | null;
}

export interface GrabitStorage {
  id: number;
  name: string;
  type: string;
  type_label: string;
  is_default: boolean;
  ready: boolean;
}

export interface GrabitFile {
  id: number;
  name: string;
  ext: string | null;
  mime_type: string | null;
  size: number | null;
  source_name: string | null;
  folder_path: string | null;
  received_at: string;
  summary: string | null;
}

export interface GrabitSaveResult {
  duplicate: boolean;
  status?: string;
  error?: string | null;
  file: GrabitFile | null;
}

const KEY = 'rc.grabit';
const DEFAULTS: GrabitSettings = { url: '', token: '', folder: '' };

export function getGrabitSettings(): GrabitSettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return DEFAULTS;
  }
}

export function setGrabitSettings(s: GrabitSettings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
  touchPrefs();
}

export const grabitReady = (s = getGrabitSettings()) => !!s.url.trim() && s.token.trim().startsWith('gbt_');

function base(s: GrabitSettings): string {
  let u = s.url.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(u)) u = 'https://' + u;
  return u.replace(/\/ext\/v1$/, '') + '/ext/v1';
}

async function call<T>(path: string, init: RequestInit = {}, s = getGrabitSettings()): Promise<T> {
  if (!grabitReady(s)) throw new Error('還沒設定 Grabit：請到「設定 → Grabit」填網址和金鑰');
  let res: Response;
  try {
    res = await fetch(base(s) + path, { ...init, headers: { Authorization: `Bearer ${s.token.trim()}`, ...(init.headers ?? {}) } });
  } catch {
    throw new Error('連不到 Grabit，請確認網址是否正確、網路是否正常');
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* 非 JSON */
  }
  if (!res.ok) {
    const msg = (body as { message?: string } | null)?.message;
    if (res.status === 401) throw new Error(`Grabit 金鑰無效：${msg ?? '請重新產生金鑰'}`);
    throw new Error(`Grabit：${msg ?? `HTTP ${res.status}`}`);
  }
  return body as T;
}

export const grabitMe = (s?: GrabitSettings) => call<{ email: string; name: string | null; role: 'admin' | 'editor' | 'viewer' }>('/me', {}, s);

/** Grabit 的雲端空間（舊版 Grabit 沒有這個 API 時回傳 null） */
export async function grabitStorages(s?: GrabitSettings): Promise<GrabitStorage[] | null> {
  try {
    return (await call<{ storages: GrabitStorage[] }>('/storages', {}, s)).storages;
  } catch (e) {
    if (/沒有這個 API|HTTP 404/.test((e as Error).message)) return null;
    throw e;
  }
}

export async function grabitFiles(q: string, offset = 0, limit = 50): Promise<{ files: GrabitFile[]; next_offset: number | null }> {
  const p = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (q.trim()) p.set('q', q.trim());
  return call(`/files?${p}`);
}

export const isPdf = (f: Pick<GrabitFile, 'name' | 'ext' | 'mime_type'>) =>
  (f.ext ?? '').toLowerCase().replace(/^\./, '') === 'pdf' || f.mime_type === 'application/pdf' || /\.pdf$/i.test(f.name);

/** 取得 5 分鐘有效的下載網址並下載內容 */
export async function grabitDownload(id: number): Promise<{ name: string; data: ArrayBuffer }> {
  const a = await call<{ url: string; name: string }>(`/files/${id}/access`, { method: 'POST' });
  const res = await fetch(a.url);
  if (!res.ok) throw new Error(`Grabit 下載失敗（HTTP ${res.status}）`);
  return { name: a.name, data: await res.arrayBuffer() };
}

export interface GrabitSaveInput {
  name: string;
  text?: string;
  /** 讓 Grabit 代為下載（例如開放取用 PDF） */
  url?: string;
  tags?: string[];
  /** 同一個 key 重送不會重複存（例如 doi:10.xxx） */
  key?: string;
}

export function grabitSave(input: GrabitSaveInput): Promise<GrabitSaveResult> {
  const s = getGrabitSettings();
  const body = { ...input, ...(s.folder.trim() ? { folder: s.folder.trim() } : {}), ...(s.storage ? { storage: s.storage } : {}) };
  return call('/files', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}
