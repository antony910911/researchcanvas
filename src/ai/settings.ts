// AI 模型設定（存在這台裝置的瀏覽器；開啟同步時會一併同步）。
import { touchPrefs } from '../sync/prefsClock';
export interface AISettings {
  /** semantic：回答問題時一併用 Gemini 語意向量找段落（預設開） */
  gemini: { apiKey: string; model: string; rpm: number; semantic?: boolean };
  ollama: { baseUrl: string; model: string };
  /** 回答後再請 AI 判斷每個結論是否被引用的原文支持（每次回答多一次呼叫；預設開） */
  checkSupport?: boolean;
}

const KEY = 'rc.ai';
export const DEFAULT_AI: AISettings = {
  gemini: { apiKey: '', model: 'gemini-2.5-flash', rpm: 8 },
  ollama: { baseUrl: 'http://localhost:11434', model: 'qwen2.5:7b' },
};

export function getAISettings(): AISettings {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return { gemini: { ...DEFAULT_AI.gemini, ...s.gemini }, ollama: { ...DEFAULT_AI.ollama, ...s.ollama }, checkSupport: s.checkSupport !== false };
  } catch {
    return DEFAULT_AI;
  }
}

export function setAISettings(s: AISettings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
  touchPrefs();
}
