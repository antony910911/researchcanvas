// Google Gemini API（免費層可用）。瀏覽器直接呼叫，金鑰只存在這台裝置。
// 免費層有速率限制，且 Google 可能用免費層的內容改進產品 → 機密資料請改用 Ollama。
import { HttpError, MIN_INTERVAL, request } from '../sources/http';
import { HANDOFF_CANCELLED, handoffGenerate, hasHandoffHost } from './handoff';
import { buildPrompt } from './prompts';
import { getAISettings, setAISettings } from './settings';
import type { AIProvider, HealthStatus, StructuredRequest, StructuredResult } from './types';
import { parseModelJson } from './validate';

const HOST = 'generativelanguage.googleapis.com';
const BASE = `https://${HOST}/v1beta`;

/** 依每分鐘呼叫上限設定最小間隔 */
export function applyGeminiRate() {
  const rpm = Math.max(1, getAISettings().gemini.rpm || 8);
  MIN_INTERVAL[HOST] = Math.ceil(60000 / rpm);
}

/** 這個 429 是「今天的次數用完」（等幾秒也沒用），不是每分鐘的速率限制 */
export const isDailyQuota = (e: unknown) => e instanceof HttpError && e.status === 429 && /PerDay/i.test(e.body);

/** 今天額度已用完的模型（只記在記憶體、以太平洋時間的日期為準，隔天自動恢復） */
const exhausted = new Map<string, string>();
const quotaDay = () => new Date(Date.now() - 8 * 3600 * 1000).toISOString().slice(0, 10);
const isExhausted = (m: string) => exhausted.get(m) === quotaDay();
export const resetGeminiQuotaMemory = () => exhausted.clear();

/** 429 時依 Google 回傳的 retryDelay 等待（最多 60 秒）；每日額度用完就不等，直接換模型 */
function retryDelay(e: HttpError, attempt: number): number | null {
  if (e.status !== 429) return null;
  if (isDailyQuota(e)) return -1;
  const m = e.body.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/);
  return Math.min(60000, m ? Number(m[1]) * 1000 + 500 : 15000 * (attempt + 1));
}

/** Google 回應裡的錯誤說明（例如「此模型已不開放給新使用者」） */
function googleMessage(e: HttpError): string {
  try {
    const m = (JSON.parse(e.body) as { error?: { message?: string } }).error?.message ?? '';
    return m.length > 160 ? m.slice(0, 160) + '…' : m;
  } catch {
    return '';
  }
}

export function geminiErrorMessage(e: unknown): string {
  if (e instanceof HttpError) {
    if (e.status === 400 && /API key not valid|API_KEY_INVALID/i.test(e.body)) return 'Gemini 金鑰無效，請到設定重新貼上';
    if (e.status === 403) return 'Gemini 拒絕存取（金鑰權限或地區限制）';
    if (e.status === 404) {
      const g = googleMessage(e);
      return `Gemini 無法使用這個模型${g ? `（Google：${g}）` : ''}，請到設定按「連線測試」，會自動改選可用的模型`;
    }
    if (e.status === 429)
      return isDailyQuota(e)
        ? 'Gemini 今天的免費額度用完了（已試過其他可用的 Gemini 模型），明天會重置；也可以在設定改用「轉交給 AI 助手」或 Ollama'
        : 'Gemini 免費額度已達上限（每分鐘或每日次數），請稍後再試，或在設定降低每分鐘呼叫次數';
    const g = googleMessage(e);
    return `Gemini 錯誤 ${e.status}${g ? `：${g}` : ''}`;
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
    // 實際送一個極小的生成請求：有些模型列得出來、查得到，但已不開放生成（新使用者會拿到 404）
    try {
      await probeGeminiModel(apiKey, model);
      return { ok: true, message: `連線成功：${model}` };
    } catch (e) {
      if (!(e instanceof HttpError) || e.status !== 404) return { ok: false, message: geminiErrorMessage(e) };
      const alt = await switchToWorkingModel(apiKey, model);
      if (alt) return { ok: true, message: `「${model}」已無法使用，已自動改用 ${alt}（連線成功）` };
      return { ok: false, message: geminiErrorMessage(e) };
    }
  },
  async generateStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    const { apiKey } = getAISettings().gemini;
    let { model } = getAISettings().gemini;
    if (!apiKey) throw new Error('尚未設定 Gemini API 金鑰（設定 → AI 模型）');
    applyGeminiRate();
    const p = buildPrompt(req.task, req.input);
    const call = (m: string) =>
      request(
        `${BASE}/models/${encodeURIComponent(m)}:generateContent`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: p.system }] },
            contents: [{ role: 'user', parts: [{ text: p.user }] }],
            generationConfig: { temperature: 0, seed: 7, responseMimeType: 'application/json' },
          }),
        },
        { timeoutMs: 90000, retries: 2, retryDelay },
      );
    let text: string | null = null;
    let lastErr: unknown = null;
    if (!isExhausted(model)) {
      try {
        text = await call(model);
      } catch (e) {
        lastErr = e;
        if (isDailyQuota(e)) exhausted.set(model, quotaDay());
        else {
          // 選的模型已下架或不開放：自動換成這個金鑰可用的模型，再試一次
          const alt = e instanceof HttpError && e.status === 404 ? await switchToWorkingModel(apiKey, model) : null;
          if (!alt) throw new Error(geminiErrorMessage(e));
          model = alt;
          try {
            text = await call(model);
          } catch (e2) {
            throw new Error(geminiErrorMessage(e2));
          }
        }
      }
    }
    if (text === null) {
      // 今天的額度用完：每個模型的免費額度分開計算，暫時改用其他 Gemini 模型（不改設定，明天自動回到原本的模型）
      const r = await callFallback(apiKey, model, call);
      if (!r) {
        const quotaMsg = geminiErrorMessage(lastErr ?? new HttpError(429, 'quota', 'PerDay'));
        // 所有 Gemini 模型都用完：請使用者轉交給自己的 AI 助手（取消就照原本回報額度用完）
        if (!hasHandoffHost()) throw new Error(quotaMsg);
        try {
          return await handoffGenerate(req, 'Gemini 今天的免費額度都用完了（明天會重置）。可以先把這一步交給你自己的 AI 助手。');
        } catch (e) {
          throw new Error((e as Error).message === HANDOFF_CANCELLED ? quotaMsg : (e as Error).message);
        }
      }
      ({ model, text } = r);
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

/** 主要模型今天的額度用完時，依序試其他模型（最多 4 個）；額度也用完的記下來，今天不再試 */
async function callFallback(apiKey: string, primary: string, call: (m: string) => Promise<string>): Promise<{ model: string; text: string } | null> {
  let list: { id: string }[];
  try {
    list = await listGeminiModels(apiKey);
  } catch {
    return null;
  }
  const candidates = rankGeminiModels(list.filter((x) => x.id !== primary && !isExhausted(x.id) && !/pro/.test(x.id))).slice(0, 4);
  for (const m of candidates) {
    try {
      return { model: m.id, text: await call(m.id) };
    } catch (e) {
      if (isDailyQuota(e)) exhausted.set(m.id, quotaDay());
      else if (!(e instanceof HttpError && (e.status === 404 || e.status === 429))) throw new Error(geminiErrorMessage(e));
    }
  }
  return null;
}

/** 列出此金鑰可用、支援 generateContent 的模型 */
export async function listGeminiModels(apiKey: string): Promise<{ id: string; label: string }[]> {
  const text = await request(`${BASE}/models?pageSize=200`, { headers: { 'x-goog-api-key': apiKey } }, { retries: 0 });
  const res = JSON.parse(text) as { models?: { name: string; displayName?: string; supportedGenerationMethods?: string[] }[] };
  return (res.models ?? [])
    .filter((m) => m.supportedGenerationMethods?.includes('generateContent') && /gemini/i.test(m.name) && !/embedding|image|tts|audio|live/i.test(m.name))
    .map((m) => ({ id: m.name.replace(/^models\//, ''), label: m.displayName ?? m.name }));
}

/** 偏好穩定版 Flash（非 lite / preview / exp），版本號大的優先；其次 Flash-Lite、其他 */
export function rankGeminiModels<T extends { id: string }>(list: T[]): T[] {
  const ver = (id: string) => Number(id.match(/gemini-(\d+(?:\.\d+)?)/)?.[1] ?? 0);
  const tier = (id: string) =>
    /preview|exp|latest|\d{3,}$/.test(id) ? 3 : /flash/.test(id) && !/lite/.test(id) ? 0 : /flash-lite/.test(id) ? 1 : /pro/.test(id) ? 4 : 2;
  return [...list].sort((a, b) => tier(a.id) - tier(b.id) || ver(b.id) - ver(a.id));
}

/** 送一個極小的生成請求，確認模型真的能用（回應內容不重要） */
export async function probeGeminiModel(apiKey: string, model: string): Promise<void> {
  await request(
    `${BASE}/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'ping' }] }], generationConfig: { maxOutputTokens: 8 } }),
    },
    { retries: 0, timeoutMs: 30000 },
  );
}

/**
 * 目前的模型不能用時，依序試這個金鑰可用的其他模型（最多 4 個），
 * 找到能用的就存進設定並回傳它的 id；都不行回傳 null。
 */
export async function switchToWorkingModel(apiKey: string, broken: string): Promise<string | null> {
  let list: { id: string }[];
  try {
    list = await listGeminiModels(apiKey);
  } catch {
    return null;
  }
  for (const m of rankGeminiModels(list.filter((x) => x.id !== broken)).slice(0, 4)) {
    try {
      await probeGeminiModel(apiKey, m.id);
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) continue;
      // 金鑰、額度、網路問題換模型也沒用；429 代表模型存在，就用它
      if (e instanceof HttpError && e.status === 429) {
        saveModel(m.id);
        return m.id;
      }
      return null;
    }
    saveModel(m.id);
    return m.id;
  }
  return null;
}

function saveModel(model: string) {
  const s = getAISettings();
  setAISettings({ ...s, gemini: { ...s.gemini, model } });
}

