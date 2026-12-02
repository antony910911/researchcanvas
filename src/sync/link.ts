// 「複製連結給其他裝置」：同步金鑰放在網址的 # 後面（瀏覽器不會把 # 後面送到伺服器），在新裝置打開就自動開啟同步
import { getSyncSettings, setSyncSettings } from './settings';

const PARAM = 'sync';

export function syncLink(token: string, base = `${location.origin}${location.pathname}`): string {
  return `${base}#${PARAM}=${encodeURIComponent(token)}`;
}

/**
 * App 開啟時呼叫：網址帶有同步金鑰就存起來並開啟同步，然後把金鑰從網址列清掉。
 * 這台裝置原本用的是另一把金鑰時，先問一次。回傳是否套用了新金鑰。
 */
export function consumeSyncLink(ask: (msg: string) => boolean = (m) => window.confirm(m)): boolean {
  const m = location.hash.match(new RegExp(`[#&]${PARAM}=([^&]+)`));
  if (!m) return false;
  const token = decodeURIComponent(m[1]).trim();
  history.replaceState(null, '', location.pathname + location.search);
  if (token.length < 32) return false;
  const cur = getSyncSettings();
  if (cur.token === token && cur.enabled) return false;
  if (cur.token && cur.token !== token && !ask('這台裝置已經用另一把同步金鑰。要改用連結裡的金鑰嗎？（這台的資料會一起上傳到新的同步空間）')) return false;
  setSyncSettings({ ...cur, token, enabled: true, prefs: cur.prefs ?? true });
  return true;
}
