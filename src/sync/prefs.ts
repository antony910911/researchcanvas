// 跨裝置同步「設定」：Gemini 模型、Ollama、目前使用的 AI、NCBI email、Grabit 網址與資料夾等。
// 以一筆 t='settings' 的紀錄存在你自己的 Cloudflare D1（由同步金鑰保護），以最後修改的為準。
// API 金鑰（Gemini、NCBI、OpenAlex、EPO、Grabit）預設不同步：雲端存的是明文，要同步得在同步設定裡自己打開。
// 外觀、字型、同步設定本身不同步（每台裝置可以不一樣）。
import { getActiveProvider, setActiveProvider } from '../ai/registry';
import { getAISettings, setAISettings, type AISettings } from '../ai/settings';
import type { ProviderId } from '../ai/types';
import { getGrabitSettings, setGrabitSettings, type GrabitSettings } from '../sources/grabit';
import { getSourceSettings, setSourceSettings, type SourceSettings } from '../sources/settings';
import { applyingPrefs, prefsMt, setPrefsMt } from './prefsClock';

export const PREFS_TABLE = 'settings';
export const PREFS_ID = 'prefs';

export interface PrefsSnapshot {
  ai: AISettings;
  provider: ProviderId;
  sources: SourceSettings;
  grabit: GrabitSettings;
}

/** 把設定裡的金鑰換成空字串（不同步金鑰時上傳這個版本） */
export function withoutSecrets(p: PrefsSnapshot): PrefsSnapshot {
  return {
    ...p,
    ai: { ...p.ai, gemini: { ...p.ai.gemini, apiKey: '' } },
    sources: { ...p.sources, ncbiApiKey: '', openAlexApiKey: '', epoKey: '', epoSecret: '' },
    grabit: { ...p.grabit, token: '' },
  };
}

export function hasSecrets(p: Partial<PrefsSnapshot> | null): boolean {
  if (!p) return false;
  const s = p.sources;
  return !!(p.ai?.gemini?.apiKey || s?.ncbiApiKey || s?.openAlexApiKey || s?.epoKey || s?.epoSecret || p.grabit?.token);
}

export function prefsSnapshot(withSecretValues = false): PrefsSnapshot {
  const snap = { ai: getAISettings(), provider: getActiveProvider().id, sources: getSourceSettings(), grabit: getGrabitSettings() };
  return withSecretValues ? snap : withoutSecrets(snap);
}

/** 雲端的金鑰是空的（對方沒有同步金鑰）時，保留這台裝置自己的金鑰 */
const keep = (remote: string | undefined, local: string) => (remote ? remote : local);

/** 套用雲端設定（較新才套用）；回傳是否有套用 */
export function applyRemotePrefs(data: Partial<PrefsSnapshot> | null, mt: number): boolean {
  if (!data || mt <= prefsMt()) return false;
  applyingPrefs(() => {
    if (data.ai) {
      const local = getAISettings();
      setAISettings({ ...data.ai, gemini: { ...data.ai.gemini, apiKey: keep(data.ai.gemini?.apiKey, local.gemini.apiKey) } });
    }
    if (data.provider) setActiveProvider(data.provider);
    if (data.sources) {
      const l = getSourceSettings();
      const r = data.sources;
      setSourceSettings({ ...l, ...r, ncbiApiKey: keep(r.ncbiApiKey, l.ncbiApiKey), openAlexApiKey: keep(r.openAlexApiKey, l.openAlexApiKey), epoKey: keep(r.epoKey, l.epoKey), epoSecret: keep(r.epoSecret, l.epoSecret) });
    }
    if (data.grabit) {
      const l = getGrabitSettings();
      setGrabitSettings({ ...data.grabit, token: keep(data.grabit.token, l.token) });
    }
  });
  setPrefsMt(mt);
  try {
    window.dispatchEvent(new Event('rc:prefs-synced'));
  } catch {
    /* 測試環境沒有 window */
  }
  return true;
}

export { prefsMt };
