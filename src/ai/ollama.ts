// Ollama 本機模型：完全免費、資料不離開電腦（Mac / Windows）。
// 從網頁呼叫需允許來源：OLLAMA_ORIGINS 設為本網站網址後重新啟動 Ollama。
// iPad 不能跑 Ollama，但可以連到同一網路（或 Tailscale）上的 Mac / PC 的 Ollama，見 docs/SETUP.md。
import { HttpError, request } from '../sources/http';
import { buildPrompt } from './prompts';
import { getAISettings } from './settings';
import type { AIProvider, HealthStatus, StructuredRequest, StructuredResult } from './types';
import { parseModelJson } from './validate';

const base = () => getAISettings().ollama.baseUrl.replace(/\/+$/, '');

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/i;

/**
 * https 網頁呼叫 http 的 Ollama 會被瀏覽器擋下（混合內容）。
 * localhost 在 Chrome / Edge / Firefox 例外可用，Safari（含 iPad）一律擋。
 */
export function mixedContentProblem(baseUrl: string, pageProtocol: string): { blocked: boolean; message: string } | null {
  let u: URL;
  try {
    u = new URL(baseUrl);
  } catch {
    return { blocked: true, message: `Ollama 網址格式不正確：${baseUrl}` };
  }
  if (pageProtocol !== 'https:' || u.protocol !== 'http:') return null;
  if (LOOPBACK.test(u.hostname)) {
    return { blocked: false, message: '本網站是 https，Safari 會擋下對 http://localhost 的呼叫；請改用 Chrome／Edge，或用 Tailscale 的 https 網址（見架設說明）' };
  }
  return {
    blocked: true,
    message: `本網站是 https，瀏覽器不允許呼叫 http 網址（${u.host}）。請在跑 Ollama 的電腦上用 Tailscale Serve 取得 https 網址（見架設說明）`,
  };
}

const pageProtocol = () => (typeof location !== 'undefined' ? location.protocol : 'http:');

function ollamaError(e: unknown): string {
  if (e instanceof HttpError) {
    if (e.status === 404) return `Ollama 找不到模型，請先在終端機執行：ollama pull ${getAISettings().ollama.model}`;
    if (e.status === 403) return 'Ollama 拒絕此網頁的請求：請設定 OLLAMA_ORIGINS 後重新啟動 Ollama';
    return `Ollama 錯誤 ${e.status}`;
  }
  const msg = (e as Error).message;
  const mixed = mixedContentProblem(base(), pageProtocol());
  if (mixed) return `${msg}。${mixed.message}`;
  return /無法連線/.test(msg)
    ? `${msg}。請確認 Ollama 已啟動、網址正確（另一台電腦需設定 OLLAMA_HOST=0.0.0.0），且 OLLAMA_ORIGINS 允許本網站（見設定頁說明）`
    : msg;
}

export const ollamaProvider: AIProvider = {
  id: 'ollama',
  label: 'Ollama（本機，免費）',
  isMock: false,
  implemented: true,
  async healthCheck(): Promise<HealthStatus> {
    const mixed = mixedContentProblem(base(), pageProtocol());
    if (mixed?.blocked) return { ok: false, message: mixed.message };
    try {
      const text = await request(`${base()}/api/tags`, {}, { retries: 0, timeoutMs: 5000 });
      const models = (JSON.parse(text) as { models?: { name: string }[] }).models?.map((m) => m.name) ?? [];
      const want = getAISettings().ollama.model;
      const has = models.some((m) => m === want || m === `${want}:latest`);
      return has
        ? { ok: true, message: `連線成功，模型 ${want} 已安裝` }
        : { ok: false, message: `已連線，但尚未安裝 ${want}（已安裝：${models.join(', ') || '無'}）` };
    } catch (e) {
      return { ok: false, message: ollamaError(e) };
    }
  },
  async generateStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    const { model } = getAISettings().ollama;
    const mixed = mixedContentProblem(base(), pageProtocol());
    if (mixed?.blocked) throw new Error(mixed.message);
    const p = buildPrompt(req.task, req.input);
    let text: string;
    try {
      text = await request(
        `${base()}/api/chat`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model,
            stream: false,
            format: 'json',
            options: { temperature: 0.2 },
            messages: [
              { role: 'system', content: p.system },
              { role: 'user', content: p.user },
            ],
          }),
        },
        { timeoutMs: 300000, retries: 0 },
      );
    } catch (e) {
      throw new Error(ollamaError(e));
    }
    const res = JSON.parse(text) as { message?: { content?: string }; prompt_eval_count?: number; eval_count?: number };
    const data = req.validate(parseModelJson(res.message?.content ?? ''));
    return {
      data,
      provider: 'ollama',
      model,
      isMock: false,
      inputTokens: res.prompt_eval_count ?? 0,
      outputTokens: res.eval_count ?? 0,
      costUsd: 0,
    };
  },
  async embed() {
    throw new Error('Ollama embedding 尚未啟用（目前檢索使用關鍵字比對）');
  },
};
