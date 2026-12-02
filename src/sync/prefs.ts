// 跨裝置同步「設定」：Gemini 金鑰與模型、Ollama、目前使用的 AI、NCBI 金鑰、Grabit 網址與金鑰。
// 以一筆 t='settings' 的紀錄存在你自己的 Cloudflare D1（由同步金鑰保護），以最後修改的為準。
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

export function prefsSnapshot(): PrefsSnapshot {
  return { ai: getAISettings(), provider: getActiveProvider().id, sources: getSourceSettings(), grabit: getGrabitSettings() };
}

/** 套用雲端設定（較新才套用）；回傳是否有套用 */
export function applyRemotePrefs(data: Partial<PrefsSnapshot> | null, mt: number): boolean {
  if (!data || mt <= prefsMt()) return false;
  applyingPrefs(() => {
    if (data.ai) setAISettings(data.ai);
    if (data.provider) setActiveProvider(data.provider);
    if (data.sources) setSourceSettings(data.sources);
    if (data.grabit) setGrabitSettings(data.grabit);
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
