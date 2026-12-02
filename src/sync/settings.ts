// 同步設定（存在這台裝置）
export interface SyncSettings {
  /** 同步伺服器網址；空白代表與本網站相同（部署在 Cloudflare 時） */
  url: string;
  /** 同步金鑰（與 Cloudflare 上的 SYNC_TOKENS 相同） */
  token: string;
  enabled: boolean;
  /** 一併同步 AI／文獻資料庫／Grabit 設定（預設開） */
  prefs?: boolean;
  /** 設定裡的 API 金鑰也一起同步（預設關：雲端存的是明文） */
  secrets?: boolean;
}

const KEY = 'rc.sync';
export const DEFAULT_SYNC: SyncSettings = { url: '', token: '', enabled: false };

export function getSyncSettings(): SyncSettings {
  try {
    return { ...DEFAULT_SYNC, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return DEFAULT_SYNC;
  }
}

export function setSyncSettings(s: SyncSettings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

/** 產生 256 位元的隨機同步金鑰（base64url） */
export function generateSyncKey(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const apiBase = (s: SyncSettings) => s.url.trim().replace(/\/+$/, '');
