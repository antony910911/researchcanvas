import { mockProvider } from './mockProvider';
import type { AIProvider, ProviderId } from './types';

/**
 * 尚未實作的 adapter（M2）。介面已固定，日後只需實作這些物件。
 * 雲端模型會透過金鑰代理呼叫，瀏覽器不持有 API key；Ollama 走本機。
 */
function pending(id: ProviderId, label: string): AIProvider {
  const err = () => new Error(`${label} adapter 尚未實作（規劃於 M2）。目前請使用 Mock。`);
  return {
    id,
    label,
    isMock: false,
    implemented: false,
    async healthCheck() {
      return { ok: false, message: '尚未實作（M2）' };
    },
    async generateStructured() {
      throw err();
    },
    async embed() {
      throw err();
    },
  };
}

export const PROVIDERS: AIProvider[] = [
  mockProvider,
  pending('claude', 'Claude（Haiku / Sonnet）'),
  pending('openai', 'OpenAI GPT'),
  pending('gemini', 'Google Gemini'),
  pending('ollama', 'Ollama（本機）'),
];

const KEY = 'rc.provider';

export function getActiveProvider(): AIProvider {
  let id: string | null = null;
  try {
    id = localStorage.getItem(KEY);
  } catch {
    /* 無 localStorage（測試或隱私模式） */
  }
  const p = PROVIDERS.find((x) => x.id === id);
  return p && p.implemented ? p : mockProvider;
}

export function setActiveProvider(id: ProviderId) {
  try {
    localStorage.setItem(KEY, id);
  } catch {
    /* ignore */
  }
}
