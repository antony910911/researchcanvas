// Google Gemini API（免費層可用）。瀏覽器直接呼叫，金鑰只存在這台裝置。
// 免費層有速率限制，且 Google 可能用免費層的內容改進產品 → 機密資料請改用 Ollama。
import { HttpError, MIN_INTERVAL, request } from '../sources/http';
import { buildPrompt } from './prompts';
import { getAISettings } from './settings';
import type { AIProvider, HealthStatus, StructuredRequest, StructuredResult } from './types';
import { parseModelJson } from './validate';

const HOST = 'generativelanguage.googleapis.com';
const BASE = `https://${HOST}/v1beta`;

/** 依每分鐘呼叫上限設定最小間隔 */
export function applyGeminiRate() {
  const rpm = Math.max(1, getAISettings().gemini.rpm || 8);
  MIN_INTERVAL[HOST] = Math.ceil(60000 / rpm);
}

/** 429 時依 Google 回傳的 retryDelay 等待（最多 60 秒） */
function retryDelay(e: HttpError, attempt: number): number | null {
  if (e.status !== 429) return null;
  const m = e.body.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/);
  return Math.min(60000, m ? Number(m[1]) * 1000 + 500 : 15000 * (attempt + 1));
}

export function geminiErrorMessage(e: unknown): string {
  if (e instanceof HttpError) {
    if (e.status === 400 && /API key not valid|API_KEY_INVALID/i.test(e.body)) return 'Gemini 金鑰無效，請到設定重新貼上';
    if (e.status === 403) return 'Gemini 拒絕存取（金鑰權限或地區限制）';
    if (e.status === 404) return 'Gemini 找不到此模型，請在設定中重新選擇模型';
    if (e.status === 429) return 'Gemini 免費額度已達上限（每分鐘或每日次數），請稍後再試，或在設定降低每分鐘呼叫次數';
    return `Gemini 錯誤 ${e.status}`;
  }
  return (e as Error).message;
}

interface GenerateResponse {
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
}

export const geminiProvider: AIProvider = {
  id: 'gemini',
  label: 'Google Gemini（免費層）',
  isMock: false,
  implemented: true,
  async healthCheck(): Promise<HealthStatus> {
    const { apiKey, model } = getAISettings().gemini;
    if (!apiKey) return { ok: false, message: '尚未填入 API 金鑰' };
    try {
      const text = await request(`${BASE}/models/${encodeURIComponent(model)}`, { headers: { 'x-goog-api-key': apiKey } }, { retries: 0 });
      const m = JSON.parse(text) as { displayName?: string };
      return { ok: true, message: `連線成功：${m.displayName ?? model}` };
    } catch (e) {
      return { ok: false, message: geminiErrorMessage(e) };
    }
  },
  async generateStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    const { apiKey, model } = getAISettings().gemini;
    if (!apiKey) throw new Error('尚未設定 Gemini API 金鑰（設定 → AI 模型）');
    applyGeminiRate();
    const p = buildPrompt(req.task, req.input);
    let text: string;
    try {
      text = await request(
        `${BASE}/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: p.system }] },
            contents: [{ role: 'user', parts: [{ text: p.user }] }],
            generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
          }),
        },
        { timeoutMs: 90000, retries: 2, retryDelay },
      );
    } catch (e) {
      throw new Error(geminiErrorMessage(e));
    }
    const res = JSON.parse(text) as GenerateResponse;
    if (res.promptFeedback?.blockReason) throw new Error(`Gemini 拒絕回應（${res.promptFeedback.blockReason}）`);
    const out = res.candidates?.[0]?.content?.parts?.map((x) => x.text ?? '').join('') ?? '';
    if (!out) throw new Error(`Gemini 沒有回傳內容（${res.candidates?.[0]?.finishReason ?? '未知原因'}）`);
    const data = req.validate(parseModelJson(out));
    return {
      data,
      provider: 'gemini',
      model,
      isMock: false,
      inputTokens: res.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: res.usageMetadata?.candidatesTokenCount ?? 0,
      costUsd: 0, // 免費層；改用付費層時需依官方價格計算
    };
  },
  async embed() {
    throw new Error('Gemini embedding 尚未啟用（目前檢索使用關鍵字比對）');
  },
};

/** 列出此金鑰可用、支援 generateContent 的模型 */
export async function listGeminiModels(apiKey: string): Promise<{ id: string; label: string }[]> {
  const text = await request(`${BASE}/models?pageSize=200`, { headers: { 'x-goog-api-key': apiKey } }, { retries: 0 });
  const res = JSON.parse(text) as { models?: { name: string; displayName?: string; supportedGenerationMethods?: string[] }[] };
  return (res.models ?? [])
    .filter((m) => m.supportedGenerationMethods?.includes('generateContent') && /gemini/i.test(m.name) && !/embedding|image|tts|audio|live/i.test(m.name))
    .map((m) => ({ id: m.name.replace(/^models\//, ''), label: m.displayName ?? m.name }));
}
