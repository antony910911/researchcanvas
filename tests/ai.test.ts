import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { geminiProvider, resetGeminiQuotaMemory } from '../src/ai/gemini';
import { ollamaProvider } from '../src/ai/ollama';
import { buildPrompt } from '../src/ai/prompts';
import { DEFAULT_AI, getAISettings, setAISettings } from '../src/ai/settings';
import type { AIProvider, JudgeOutput, StructuredRequest } from '../src/ai/types';
import { parseModelJson, validateJudge, validateKeywords } from '../src/ai/validate';
import { pickDefaultGemini } from '../src/components/SettingsDialog';
import { db, ResearchDB, useDatabase } from '../src/db/db';
import type { Chunk, ImportedRef, Paper } from '../src/domain/types';
import { checkClaim } from '../src/import/claimCheck';

// 最小 localStorage（測試環境沒有）
function memoryStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
}

beforeEach(() => {
  resetGeminiQuotaMemory();
  vi.stubGlobal('localStorage', memoryStorage());
  setAISettings({ ...DEFAULT_AI, gemini: { apiKey: 'AIzaTEST', model: 'gemini-2.5-flash', rpm: 60000 } });
});
afterEach(() => vi.unstubAllGlobals());

const KW_REQ: StructuredRequest<ReturnType<typeof validateKeywords>> = {
  task: 'extract_keywords',
  input: { text: '厭氧消化 VFA 軟感測器' },
  validate: validateKeywords,
};
const KW_JSON = { concepts: ['anaerobic digestion'], synonyms: ['AD'], mesh: [], exclusions: [], booleanQuery: '("anaerobic digestion")' };

describe('模型輸出解析與驗證', () => {
  it('parseModelJson：容許 ```json 區塊與前後文字', () => {
    expect(parseModelJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseModelJson('好的，結果如下：{"a":2} 以上')).toEqual({ a: 2 });
    expect(() => parseModelJson('不是 JSON')).toThrow();
  });
  it('validateJudge：未知判斷值會被拒絕', () => {
    expect(validateJudge({ verdict: 'supports', chunkId: 'c1', quote: 'x', rationale: 'r' }).verdict).toBe('supports');
    expect(() => validateJudge({ verdict: 'maybe', chunkId: null, quote: null, rationale: '' })).toThrow();
  });
  it('提示詞要求只輸出 JSON 與逐字引文', () => {
    const p = buildPrompt('judge_support', { claim: 'X', passages: [{ chunkId: 'c1', section: 'abstract', text: 'Y' }] });
    expect(p.system).toMatch(/JSON/);
    expect(p.user).toContain('c1');
    expect(p.user).toMatch(/逐字/);
  });
  it('依版本挑選預設 Gemini 模型（穩定版 Flash 優先）', () => {
    expect(pickDefaultGemini([{ id: 'gemini-2.5-flash' }, { id: 'gemini-3.0-flash' }, { id: 'gemini-3.5-flash-preview' }, { id: 'gemini-3.0-flash-lite' }])).toBe('gemini-3.0-flash');
    expect(pickDefaultGemini([{ id: 'gemini-2.5-pro' }, { id: 'gemini-2.5-flash-lite' }])).toBe('gemini-2.5-flash-lite');
  });
});

describe('Gemini adapter', () => {
  it('金鑰放在標頭、不放網址；解析回應與用量', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: '```json\n' + JSON.stringify(KW_JSON) + '\n```' }] } }],
        usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 30 },
      })),
    );
    vi.stubGlobal('fetch', fetchMock);
    const r = await geminiProvider.generateStructured(KW_REQ);
    expect(r.data.concepts).toEqual(['anaerobic digestion']);
    expect(r).toMatchObject({ provider: 'gemini', model: 'gemini-2.5-flash', isMock: false, inputTokens: 120, outputTokens: 30, costUsd: 0 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('/models/gemini-2.5-flash:generateContent');
    expect(url).not.toContain('AIzaTEST');
    expect((init!.headers as Record<string, string>)['x-goog-api-key']).toBe('AIzaTEST');
    const body = JSON.parse(init!.body as string);
    expect(body.generationConfig.responseMimeType).toBe('application/json');
  });
  it('沒有金鑰時清楚提示', async () => {
    setAISettings(DEFAULT_AI);
    await expect(geminiProvider.generateStructured(KW_REQ)).rejects.toThrow(/尚未設定 Gemini API 金鑰/);
    expect((await geminiProvider.healthCheck()).ok).toBe(false);
  });
  it('金鑰無效', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":{"message":"API key not valid. Please pass a valid API key."}}', { status: 400 })));
    await expect(geminiProvider.generateStructured(KW_REQ)).rejects.toThrow(/金鑰無效/);
  });
  it('429：依 retryDelay 重試，成功就回傳', async () => {
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      if (n++ === 0) return new Response('{"error":{"details":[{"retryDelay":"0s"}]}}', { status: 429 });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(KW_JSON) }] } }] }));
    }));
    const r = await geminiProvider.generateStructured(KW_REQ);
    expect(r.data.booleanQuery).toContain('anaerobic');
    expect(n).toBe(2);
  });
  it('429 持續：回報免費額度已達上限，不改用 Mock', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":{"details":[{"retryDelay":"0s"}]}}', { status: 429 })));
    await expect(geminiProvider.generateStructured(KW_REQ)).rejects.toThrow(/免費額度已達上限/);
  });
  // 模型查得到（GET 200）但已不開放生成（404）：Google 對新使用者下架舊模型時就是這樣
  const RETIRED = '{"error":{"code":404,"message":"This model models/gemini-2.5-flash is no longer available to new users."}}';
  const LIST = JSON.stringify({ models: [
    { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-2.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3-flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3-flash-preview', supportedGenerationMethods: ['generateContent'] },
  ] });
  const fakeGoogle = (dead: string[]) => vi.fn(async (url: string) => {
    if (url.includes('/models?')) return new Response(LIST);
    const m = url.match(/models\/([^:?]+)(:generateContent)?/)!;
    if (!m[2]) return new Response(JSON.stringify({ displayName: m[1] }));
    if (dead.includes(m[1])) return new Response(RETIRED, { status: 404 });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(KW_JSON) }] } }] }));
  });
  it('選的模型已不開放生成：自動換成可用的模型並重試，存進設定', async () => {
    const f = fakeGoogle(['gemini-2.5-flash']);
    vi.stubGlobal('fetch', f);
    const r = await geminiProvider.generateStructured(KW_REQ);
    expect(r.model).toBe('gemini-3-flash');
    expect(getAISettings().gemini.model).toBe('gemini-3-flash');
    expect(r.data.concepts).toEqual(['anaerobic digestion']);
  });
  const DAILY = '{"error":{"code":429,"details":[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]}]}}';
  const quotaGoogle = (spent: string[]) => vi.fn(async (url: string) => {
    if (url.includes('/models?')) return new Response(LIST);
    const m = url.match(/models\/([^:?]+):generateContent/)!;
    if (spent.includes(m[1])) return new Response(DAILY, { status: 429 });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(KW_JSON) }] } }] }));
  });
  it('今天的額度用完：不等待，暫時改用其他 Gemini 模型，設定不變，之後直接用替代模型', async () => {
    const f = quotaGoogle(['gemini-2.5-flash']);
    vi.stubGlobal('fetch', f);
    const r = await geminiProvider.generateStructured(KW_REQ);
    expect(r.model).toBe('gemini-3-flash');
    expect(getAISettings().gemini.model).toBe('gemini-2.5-flash');
    const before = f.mock.calls.filter(([u]) => String(u).includes('gemini-2.5-flash:generateContent')).length;
    expect(before).toBe(1); // 每日額度不重試
    await geminiProvider.generateStructured(KW_REQ);
    expect(f.mock.calls.filter(([u]) => String(u).includes('gemini-2.5-flash:generateContent')).length).toBe(1);
  });
  it('所有 Gemini 模型今天都用完：說明明天重置，以及可以改用轉交或 Ollama', async () => {
    vi.stubGlobal('fetch', quotaGoogle(['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-3-flash', 'gemini-3-flash-preview']));
    await expect(geminiProvider.generateStructured(KW_REQ)).rejects.toThrow(/今天的免費額度用完/);
  });
  it('連線測試會實際試生成，不會只查到模型就說成功', async () => {
    vi.stubGlobal('fetch', fakeGoogle(['gemini-2.5-flash', 'gemini-3-flash']));
    const h = await geminiProvider.healthCheck();
    expect(h.ok).toBe(true);
    expect(h.message).toMatch(/已自動改用 gemini-2.5-flash-lite/);
    expect(getAISettings().gemini.model).toBe('gemini-2.5-flash-lite');
  });
  it('所有模型都不能用時，顯示 Google 的原因', async () => {
    vi.stubGlobal('fetch', fakeGoogle(['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-3-flash', 'gemini-3-flash-preview']));
    await expect(geminiProvider.generateStructured(KW_REQ)).rejects.toThrow(/no longer available to new users/);
    expect((await geminiProvider.healthCheck()).ok).toBe(false);
  });
  it('輸出格式錯誤時停止，不接受', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"concepts":"x"}' }] } }] }))));
    await expect(geminiProvider.generateStructured(KW_REQ)).rejects.toThrow();
  });
});

describe('Ollama adapter', () => {
  it('呼叫 /api/chat 並要求 JSON 格式', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ message: { content: JSON.stringify(KW_JSON) }, prompt_eval_count: 50, eval_count: 20 })),
    );
    vi.stubGlobal('fetch', fetchMock);
    const r = await ollamaProvider.generateStructured(KW_REQ);
    expect(r).toMatchObject({ provider: 'ollama', model: 'qwen2.5:7b', inputTokens: 50, outputTokens: 20 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://localhost:11434/api/chat');
    expect(JSON.parse(init!.body as string)).toMatchObject({ model: 'qwen2.5:7b', stream: false, format: 'json' });
  });
  it('連線測試：提示尚未安裝的模型', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ models: [{ name: 'llama3.2:latest' }] }))));
    const h = await ollamaProvider.healthCheck();
    expect(h.ok).toBe(false);
    expect(h.message).toMatch(/尚未安裝 qwen2.5:7b/);
  });
});

// ---------- ChatGPT 主張核實：真實模型判斷路徑 ----------

const ABSTRACT =
  'Volatile fatty acids accumulation is a process health indicator. A VFA soft-sensor was developed based on support vector machine and used for generating the residuals.';

async function seedPaper() {
  const now = Date.now();
  const paper: Paper = {
    id: 'p1', ownerId: 'local', createdAt: now, updatedAt: now, source: 'pubmed',
    externalIds: { pmid: '1', pmcid: null, doi: null }, title: 'T', authors: ['A'], journal: 'J', year: 2020,
    abstract: ABSTRACT, fullTextStatus: 'abstract_only', isMock: false,
  };
  const chunk: Chunk = { id: 'c1', paperId: 'p1', section: 'abstract', ordinal: 0, text: ABSTRACT, page: null, xmlParagraphId: null, textHash: 'h' };
  await db.papers.put(paper);
  await db.chunks.put(chunk);
}

const REF: ImportedRef = { id: 'r1', raw: 'x', pmid: '1', status: 'verified', foundIn: 'pubmed', diffs: [], note: '', paperId: 'p1' };

function fakeProvider(judge: JudgeOutput | Error): AIProvider & { calls: string[] } {
  const calls: string[] = [];
  return {
    id: 'gemini', label: 'fake', isMock: false, implemented: true, calls,
    async healthCheck() { return { ok: true, message: '' }; },
    async embed() { return []; },
    async generateStructured<T>(req: StructuredRequest<T>) {
      calls.push(req.task);
      if (req.task === 'extract_keywords') {
        return { data: req.validate({ concepts: ['soft-sensor', 'support vector machine'], synonyms: ['SVM'], mesh: [], exclusions: [], booleanQuery: 'x' }), provider: 'gemini', model: 'm', isMock: false, inputTokens: 0, outputTokens: 0, costUsd: 0 };
      }
      if (judge instanceof Error) throw judge;
      return { data: req.validate(judge), provider: 'gemini', model: 'gemini-test', isMock: false, inputTokens: 0, outputTokens: 0, costUsd: 0 };
    },
  };
}

const CLAIM = { id: 'k1', text: 'VFA 軟感測器使用支持向量機 (support vector machine) 建立 [1]', refIds: ['r1'] };

describe('主張核實：AI 判斷原文是否支持', () => {
  beforeEach(async () => {
    useDatabase(new ResearchDB('ai-' + Math.random()));
    await db.open();
    await seedPaper();
  });

  it('支持：引文逐字存在 → 保留段落，附 AI 判斷', async () => {
    const quote = 'A VFA soft-sensor was developed based on support vector machine and used for generating the residuals.';
    const p = fakeProvider({ verdict: 'supports', chunkId: 'c1', quote, rationale: '摘要明確寫出以 SVM 建立軟感測器' });
    const r = await checkClaim(p, 'proj', CLAIM, [REF]);
    expect(p.calls).toEqual(['extract_keywords', 'judge_support']);
    expect(r.verdict).toBe('passage_abstract');
    expect(r.evidence!.quote).toBe(quote);
    expect(r.evidence!.verification).toBe('verified_quote');
    expect(r.judgement).toMatchObject({ verdict: 'supports', model: 'gemini-test' });
    expect(r.judgement!.quoteReplaced).toBeUndefined();
  });

  it('模型改寫引文 → 不採用，改列原文中的句子並註明', async () => {
    const p = fakeProvider({ verdict: 'partial', chunkId: 'c1', quote: 'An SVM soft sensor predicted VFA with 95% accuracy.', rationale: '部分' });
    const r = await checkClaim(p, 'proj', CLAIM, [REF]);
    expect(r.judgement!.quoteReplaced).toBe(true);
    expect(r.evidence!.verification).toBe('verified_quote');
    expect(ABSTRACT).toContain(r.evidence!.quote);
  });

  it('相反 → contradicted', async () => {
    const p = fakeProvider({ verdict: 'contradicts', chunkId: 'c1', quote: 'Volatile fatty acids accumulation is a process health indicator.', rationale: 'x' });
    expect((await checkClaim(p, 'proj', CLAIM, [REF])).verdict).toBe('contradicted');
  });

  it('無關 → 原文未見相關段落', async () => {
    const p = fakeProvider({ verdict: 'unrelated', chunkId: null, quote: null, rationale: '沒談到' });
    const r = await checkClaim(p, 'proj', CLAIM, [REF]);
    expect(r.verdict).toBe('no_passage');
    expect(r.evidence).toBeNull();
  });

  it('模型指向不在候選中的段落 → 不採用該段落', async () => {
    const p = fakeProvider({ verdict: 'supports', chunkId: 'c-other', quote: 'Volatile fatty acids accumulation is a process health indicator.', rationale: 'x' });
    const r = await checkClaim(p, 'proj', CLAIM, [REF]);
    expect(r.evidence!.chunkId).toBe('c1');
  });

  it('AI 失敗 → 明確記錄錯誤，結果僅為字面比對', async () => {
    const p = fakeProvider(new Error('Gemini 免費額度已達上限'));
    const r = await checkClaim(p, 'proj', CLAIM, [REF]);
    expect(r.judgement!.error).toMatch(/免費額度/);
    expect(r.judgement!.verdict).toBeNull();
    expect(r.verdict).toBe('passage_abstract');
  });
});

describe('Ollama 混合內容偵測', () => {
  it('http 網頁不受限', async () => {
    const { mixedContentProblem } = await import('../src/ai/ollama');
    expect(mixedContentProblem('http://192.168.1.5:11434', 'http:')).toBeNull();
  });
  it('https 網頁 + https Ollama（Tailscale）沒問題', async () => {
    const { mixedContentProblem } = await import('../src/ai/ollama');
    expect(mixedContentProblem('https://mac.tail1234.ts.net', 'https:')).toBeNull();
  });
  it('https 網頁 + http localhost：警告但不阻擋（Chrome 可用、Safari 不行）', async () => {
    const { mixedContentProblem } = await import('../src/ai/ollama');
    expect(mixedContentProblem('http://localhost:11434', 'https:')).toMatchObject({ blocked: false });
  });
  it('https 網頁 + http 區網 IP：阻擋並提示 Tailscale', async () => {
    const { mixedContentProblem } = await import('../src/ai/ollama');
    const r = mixedContentProblem('http://192.168.1.5:11434', 'https:')!;
    expect(r.blocked).toBe(true);
    expect(r.message).toMatch(/Tailscale/);
  });
  it('網址格式錯誤', async () => {
    const { mixedContentProblem } = await import('../src/ai/ollama');
    expect(mixedContentProblem('192.168.1.5', 'https:')!.blocked).toBe(true);
  });
});
