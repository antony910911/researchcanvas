// 學術 API 的使用者設定（存在本機瀏覽器）。NCBI API key 為免費申請，可把速率上限從 3 次/秒提高到 10 次/秒。
import { touchPrefs } from '../sync/prefsClock';
import { setHostInterval } from './http';

export interface SourceSettings {
  ncbiApiKey: string;
  /** NCBI 建議附上聯絡 email；選填，只送到 NCBI */
  ncbiEmail: string;
  /** OpenAlex 免費 API key：沒有 key 時，同一個網路（IP）每天只有很少的免費額度，大家共用 */
  openAlexApiKey: string;
}

const KEY = 'rc.sources';
const DEFAULTS: SourceSettings = { ncbiApiKey: '', ncbiEmail: '', openAlexApiKey: '' };

export function getSourceSettings(): SourceSettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return DEFAULTS;
  }
}

export function setSourceSettings(s: SourceSettings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
  touchPrefs();
  applySourceSettings();
}

export function applySourceSettings() {
  setHostInterval('eutils.ncbi.nlm.nih.gov', getSourceSettings().ncbiApiKey ? 110 : 350);
}
