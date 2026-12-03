import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { geminiProvider, resetGeminiQuotaMemory } from '../src/ai/gemini';
import { finishHandoff, HANDOFF_CANCELLED, handoffProvider, registerHandoffHost, type HandoffRequest } from '../src/ai/handoff';
import { DEFAULT_AI, setAISettings } from '../src/ai/settings';
import type { StructuredRequest } from '../src/ai/types';
import { validateKeywords } from '../src/ai/validate';

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), clear: () => m.clear() };
}
const REQ: StructuredRequest<ReturnType<typeof validateKeywords>> = { task: 'extract_keywords', input: { text: '厭氧消化 VFA 軟感測器' }, validate: validateKeywords };
const GOOD = JSON.stringify({ concepts: ['anaerobic digestion'], synonyms: ['AD'], mesh: [], exclusions: [], booleanQuery: '("anaerobic digestion")' });

let seen: HandoffRequest[] = [];
let off: () => void = () => {};
beforeEach(() => {
  resetGeminiQuotaMemory();
  vi.stubGlobal('localStorage', memoryStorage());
  setAISettings({ ...DEFAULT_AI, gemini: { apiKey: 'AIzaTEST', model: 'gemini-2.5-flash', rpm: 60000 } });
  seen = [];
  off = registerHandoffHost((q) => (seen = q));
});
afterEach(() => {
  off();
  vi.unstubAllGlobals();
});
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('轉交給 AI 助手', () => {
  it('提示交給畫面；貼回不合格的內容會被擋下，合格才繼續，結果記下用的 AI', async () => {
    const p = handoffProvider.generateStructured(REQ);
    await tick();
    expect(seen).toHaveLength(1);
    const req = seen[0];
    expect(req.prompt).toContain('厭氧消化 VFA 軟感測器');
    expect(req.prompt).toContain('只回傳一段 JSON');
    expect(() => req.check('我覺得關鍵字是 anaerobic digestion')).toThrow();
    expect(() => req.check('```json\n' + GOOD + '\n```')).not.toThrow();
    finishHandoff(req.id, { text: '```json\n' + GOOD + '\n```', assistant: 'ChatGPT' });
    const r = await p;
    expect(r).toMatchObject({ provider: 'handoff', model: 'ChatGPT', isMock: false });
    expect(r.data.concepts).toEqual(['anaerobic digestion']);
    expect(seen).toHaveLength(0);
  });
  it('多個任務排隊，一次處理一個；取消會讓那一步失敗', async () => {
    const a = handoffProvider.generateStructured(REQ);
    const b = handoffProvider.generateStructured(REQ);
    await tick();
    expect(seen).toHaveLength(2);
    finishHandoff(seen[0].id, new Error(HANDOFF_CANCELLED));
    await expect(a).rejects.toThrow(HANDOFF_CANCELLED);
    finishHandoff(seen[0].id, { text: GOOD, assistant: '' });
    expect((await b).model).toBe('外部 AI 助手');
  });
  it('沒有畫面時不會卡住，直接說明', async () => {
    off();
    await expect(handoffProvider.generateStructured(REQ)).rejects.toThrow(/App 畫面/);
  });

  const LIST = JSON.stringify({ models: [{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-2.5-flash-lite', supportedGenerationMethods: ['generateContent'] }] });
  const allSpent = () => vi.fn(async (url: string) =>
    url.includes('/models?') ? new Response(LIST) : new Response('{"error":{"details":[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]}]}}', { status: 429 }));

  it('Gemini 所有模型今天都用完：自動跳出轉交，貼回後照常得到結果', async () => {
    vi.stubGlobal('fetch', allSpent());
    const p = geminiProvider.generateStructured(REQ);
    for (let i = 0; i < 20 && !seen.length; i++) await tick();
    expect(seen[0].reason).toMatch(/Gemini 今天的免費額度都用完了/);
    finishHandoff(seen[0].id, { text: GOOD, assistant: 'Claude' });
    expect(await p).toMatchObject({ provider: 'handoff', model: 'Claude' });
  });
  it('Gemini 用完時取消轉交：照原本說明額度用完', async () => {
    vi.stubGlobal('fetch', allSpent());
    const p = geminiProvider.generateStructured(REQ);
    for (let i = 0; i < 20 && !seen.length; i++) await tick();
    finishHandoff(seen[0].id, new Error(HANDOFF_CANCELLED));
    await expect(p).rejects.toThrow(/今天的免費額度用完/);
  });
});
