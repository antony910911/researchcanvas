// ⚠️ MOCK provider：不呼叫任何模型。用規則與字典模擬輸出，讓介面與資料流程可以端到端測試。
// 所有輸出都帶 isMock = true，UI 會顯示 MOCK 徽章；文字也以 [MOCK] 開頭。
import type { Purpose } from '../domain/types';
import { tokenize } from '../sources/text';
import type {
  AIProvider,
  AnswerInput,
  AnswerOutput,
  ClassifyInput,
  ClassifyOutput,
  ExtractKeywordsInput,
  ExtractKeywordsOutput,
  FollowUpInput,
  FollowUpOutput,
  ProposeInput,
  ProposeOutput,
  ReviewInput,
  ReviewOutput,
  StructuredRequest,
  StructuredResult, SynthesizeInput, SynthesizeOutput } from './types';

/** 小型中英對照字典（僅供 mock 示範） */
const ZH_EN: [RegExp, string[], string[]][] = [
  [/厭氧|醱酵|發酵|消化槽|沼氣/, ['anaerobic digestion'], ['biogas', 'digester']],
  [/揮發性脂肪酸|VFA|脂肪酸/i, ['volatile fatty acids'], ['VFA']],
  [/甲烷/, ['methane'], ['methane yield']],
  [/機器學習|AI|人工智慧|神經網路|模型/i, ['machine learning'], ['neural network', 'soft sensor']],
  [/推估|預測|估計/, ['prediction'], ['estimating']],
  [/監測|監控|感測/, ['monitoring'], ['soft sensor', 'online']],
  [/跨場域|跨廠|遷移|移轉|泛化/, ['transfer'], ['site', 'domain adaptation']],
  [/失效|失敗|崩潰|不穩定/, ['failure'], ['instability', 'stability']],
  [/滴定|鹼度/, ['titration'], ['alkalinity']],
  [/光譜|近紅外/, ['spectroscopy'], ['near-infrared']],
  [/微生物|菌相/, ['microbial community'], ['methanogens']],
  [/資料品質|數據品質|缺值/, ['data quality'], ['missing values', 'sensor drift']],
  [/混合模型|機理/, ['hybrid model'], ['mechanistic']],
  [/門檻|閾值|警戒|臨界/, ['threshold'], ['ratio']],
  [/輸入|變數|特徵/, ['inputs'], ['features']],
];
const MESH: Record<string, string> = {
  'anaerobic digestion': 'Anaerobiosis',
  'volatile fatty acids': 'Fatty Acids, Volatile',
  methane: 'Methane',
  'machine learning': 'Machine Learning',
  'microbial community': 'Microbiota',
};

function extractKeywords({ text }: ExtractKeywordsInput): ExtractKeywordsOutput {
  // 每個概念一組（概念 + 同義詞以 OR 連接），組與組之間以 AND 連接
  const groups: string[][] = [];
  const seen = new Set<string>();
  const add = (terms: string[]) => {
    const g = terms.filter((t) => !seen.has(t.toLowerCase()));
    g.forEach((t) => seen.add(t.toLowerCase()));
    if (g.length) groups.push(g);
  };
  for (const [re, c, s] of ZH_EN) if (re.test(text)) add([...c, ...s]);
  // 英文輸入：直接取詞
  for (const t of tokenize(text)) if (/^[a-z][a-z0-9-]+$/.test(t) && t.length > 2) add([t]);
  const concepts = groups.map((g) => g[0]).slice(0, 8);
  const synonyms = groups.flatMap((g) => g.slice(1)).slice(0, 10);
  const mesh = concepts.map((x) => MESH[x]).filter(Boolean);
  const q = (t: string) => (t.includes(' ') ? `"${t}"` : t);
  // 只用前 3 組，避免條件過嚴導致真實資料庫查無結果（可在介面中編輯）
  const booleanQuery = groups
    .slice(0, 3)
    .map((g) => (g.length > 1 ? `(${g.map(q).join(' OR ')})` : q(g[0])))
    .join(' AND ');
  return { concepts, synonyms, mesh, booleanQuery };
}

const RULES: [Purpose, RegExp][] = [
  ['map', /有哪些|概覽|現況|發展|地圖|路線|分類|綜述|overview|review|landscape|what are/i],
  ['method', /如何|怎麼|方法|步驟|流程|操作|量測|測量|how to|how do|method|protocol/i],
  ['number', /多少|數值|參數|範圍|濃度|速率|比例|閾值|門檻|誤差|how much|how many|value|rate|threshold/i],
  ['gap', /為什麼|為何|限制|缺口|失效|失敗|不足|未來|問題|挑戰|why|limitation|gap|fail/i],
];

function classify({ question }: ClassifyInput): ClassifyOutput {
  const purposes = RULES.filter(([, re]) => re.test(question)).map(([p]) => p);
  return {
    purposes: purposes.length ? purposes : ['map'],
    rationale: purposes.length
      ? '[MOCK] 依問題中的關鍵詞規則比對（非語意判斷）'
      : '[MOCK] 沒有比對到規則，預設歸為「建立地圖」',
  };
}

/** 從段落挑出最相關的一句（原文逐字擷取，確保可通過證據閘門）；找數字時偏好含數字的句子 */
function pickSentence(text: string, terms: string[], preferNumbers: boolean): string {
  const sentences = text.split(/(?<=[.!?。])\s+/).map((s) => s.trim()).filter(Boolean);
  const lower = terms.map((t) => t.toLowerCase());
  const score = (s: string) =>
    lower.filter((t) => s.toLowerCase().includes(t)).length + (preferNumbers && /\d/.test(s) ? 1.5 : 0);
  let i = 0;
  sentences.forEach((s, j) => score(s) > score(sentences[i]) && (i = j));
  // 找數字：若最佳句沒有數字而下一句有，一併引用（連續原文，仍可逐字比對）
  if (preferNumbers && !/\d/.test(sentences[i]) && /\d/.test(sentences[i + 1] ?? '')) return sentences[i] + ' ' + sentences[i + 1];
  return sentences[i];
}

const NUM_RE = /(\d+(?:\.\d+)?)\s*(mg\/L|°C|%|L|days|minutes|neurons)?/;

function answer(input: AnswerInput): AnswerOutput {
  const terms = [...input.keywords, ...tokenize(input.question)];
  const wantNumbers = input.purposes.includes('number');
  const out: AnswerOutput = { claims: [], evidence: [], measurements: [], limitations: [], gaps: [] };
  if (input.passages.length === 0) {
    out.claims.push({
      text: '[MOCK] 目前文獻池中找不到與此問題相關的段落，無法回答。建議擴充檢索。',
      kind: 'ai_inference',
      relation: 'context',
      evidenceRefs: [],
    });
    out.gaps.push('文獻池內證據不足');
    return out;
  }
  input.passages.slice(0, 5).forEach((p) => {
    const quote = pickSentence(p.text, terms, wantNumbers);
    const idx = out.evidence.push({ chunkId: p.chunkId, quote }) - 1;
    const kind =
      p.section === 'discussion' || p.section === 'limitations' ? 'author_interpretation' : 'fact';
    out.claims.push({
      text: `[MOCK] ${kind === 'fact' ? '原文陳述' : '作者認為'}：${quote}`,
      kind,
      relation: 'supports',
      evidenceRefs: [idx],
    });
    const m = quote.match(NUM_RE);
    if (m && wantNumbers) {
      out.measurements.push({ value: Number(m[1]), unit: m[2] ?? null, baseline: null, conditions: null, evidenceRef: idx });
    }
    if (p.section === 'limitations') out.gaps.push(`[MOCK] 原文限制：${quote}`);
  });
  out.claims.push({
    text: '[MOCK 推論] 以上段落在關鍵字上與問題相關；此為模擬推論，非真實模型輸出，請人工核對。',
    kind: 'ai_inference',
    relation: 'context',
    evidenceRefs: out.evidence.map((_, i) => i),
  });
  out.limitations.push('Mock provider 只做關鍵字比對與逐字擷取，沒有理解語意，也不判斷段落是否真的支持結論。');
  return out;
}

/** 第一輪問題：用固定模板組問題（不懂語意，只示範流程） */
const TEMPLATES: Record<Purpose, string[]> = {
  map: ['目前「{t}」有哪些主要技術路線？', '「{t}」的研究發展到什麼成熟度？', '「{t}」有哪些實際應用案例？'],
  method: ['做「{t}」需要哪些輸入資料或量測？', '「{t}」常用哪些方法建立與訓練？', '如何驗證「{t}」的準確性？'],
  number: ['「{t}」目前能達到的準確度是多少？', '「{t}」需要多少資料量？', '導入「{t}」的成本與效益大約多少？'],
  gap: ['「{t}」還有哪些尚未解決的問題？', '「{t}」為什麼難以跨場域使用？', '「{t}」有哪些尚未被驗證的假說？'],
};

function propose(input: ProposeInput): ProposeOutput {
  const t = input.topic.replace(/[？?。]$/, '').slice(0, 30) || '這個主題';
  const questions = (Object.keys(TEMPLATES) as Purpose[]).flatMap((purpose) =>
    TEMPLATES[purpose].map((x) => ({ purpose, text: `[MOCK] ${x.replace('{t}', t)}`, why: '[MOCK] 固定模板產生，非真實模型的判斷' })),
  );
  return { questions: questions.filter((q) => !input.existing.includes(q.text)) };
}

function followUp(input: FollowUpInput): FollowUpOutput {
  const q = input.question.replace(/^\[MOCK\]\s*/, '').replace(/[？?]$/, '');
  const weak = input.claims.some((c) => c.status !== 'ok');
  const out: FollowUpOutput['questions'] = [
    { purpose: 'number', text: `[MOCK] 「${q}」的關鍵數值在什麼條件下量到？`, why: '[MOCK] 模板：追問數值的條件' },
    { purpose: 'gap', text: `[MOCK] 「${q}」有沒有相反的證據？`, why: '[MOCK] 模板：找相反證據' },
  ];
  if (weak || input.gaps.length) out.push({ purpose: 'method', text: `[MOCK] 要怎麼設計實驗補足「${q}」的證據？`, why: '[MOCK] 答案有證據不足或缺口' });
  if (input.avoid?.length) {
    out.push(
      { purpose: 'map', text: `[MOCK] 「${q}」還有哪些不同的做法？`, why: '[MOCK] 換一批：改從地圖角度' },
      { purpose: 'method', text: `[MOCK] 「${q}」的關鍵操作參數是什麼？`, why: '[MOCK] 換一批：改從方法角度' },
    );
  }
  const skip = new Set([...input.existing, ...(input.avoid ?? [])]);
  return { questions: out.filter((x) => !skip.has(x.text)) };
}

const MOCK_REVIEW: Record<string, { comment: string; purpose: Purpose; ask: (q: string) => string }> = {
  domain_expert: { comment: '[MOCK] 確認問題裡的名詞定義是否和領域慣用一致', purpose: 'map', ask: (q) => `[MOCK] 「${q}」的關鍵機制目前有共識嗎？` },
  experimentalist: { comment: '[MOCK] 需要說明操作條件與對照組才能用實驗回答', purpose: 'method', ask: (q) => `[MOCK] 要驗證「${q}」，最少需要哪些量測項目？` },
  data_analyst: { comment: '[MOCK] 需要確認資料量與變數是否足夠建模', purpose: 'number', ask: (q) => `[MOCK] 「${q}」需要多少筆資料才可信？` },
  critic: { comment: '[MOCK] 這個問題隱含了一個尚未查證的假設', purpose: 'gap', ask: (q) => `[MOCK] 有沒有和「${q}」相反的證據？` },
  industry: { comment: '[MOCK] 需要考慮實場的成本與維護', purpose: 'gap', ask: (q) => `[MOCK] 「${q}」在實場的成本限制是什麼？` },
  grant_reviewer: { comment: '[MOCK] 預期成果需要可以量化的指標', purpose: 'method', ask: (q) => `[MOCK] 「${q}」的成果要用什麼指標衡量？` },
};

function review(input: ReviewInput): ReviewOutput {
  const q = input.question.replace(/^\[MOCK\]\s*/, '').replace(/[？?]$/, '');
  return {
    reviews: input.roles.map((r) => {
      const t = MOCK_REVIEW[r.id] ?? MOCK_REVIEW.critic;
      const text = t.ask(q);
      return {
        role: r.id as ReviewOutput['reviews'][number]['role'],
        comments: [t.comment + (input.claims.length ? '' : '（尚未有答案）')],
        question: input.existing.includes(text) ? null : { purpose: t.purpose, text, why: '[MOCK] 模板' },
      };
    }),
  };
}

/** 知識收斂（規則模擬）：證據已比對的結論做知識卡、反駁或原文相反的做矛盾卡、答案缺口做未解問題卡 */
function synthesize(input: SynthesizeInput): SynthesizeOutput {
  const cards: SynthesizeOutput['cards'] = [];
  const short = (t: string) => t.replace(/^\[MOCK\]\s*/, '').replace(/[？?]$/, '').slice(0, 18);
  for (const n of input.notes) {
    const ok = n.claims.filter((c) => c.status === 'ok' && c.relation !== 'refutes');
    if (ok.length && cards.filter((c) => c.kind === 'knowledge').length < 4)
      cards.push({ kind: 'knowledge', title: `[MOCK] ${short(n.question)}`, body: `[MOCK] ${ok.slice(0, 2).map((c) => c.text.replace(/^\[MOCK\]\s*/, '')).join('；')}`, sources: [{ note: n.index, claims: ok.slice(0, 2).map((c) => c.index) }] });
  }
  const pro = input.notes.flatMap((n) => n.claims.filter((c) => c.relation === 'supports' && c.status !== 'insufficient_evidence').map((c) => ({ note: n.index, claim: c.index })));
  const con = input.notes.flatMap((n) => n.claims.filter((c) => c.relation === 'refutes' || c.support === 'contradicts').map((c) => ({ note: n.index, claim: c.index })));
  if (pro.length && con.length)
    cards.push({ kind: 'conflict', title: '[MOCK] 結果不一致', body: '[MOCK] 有結論支持、也有結論反駁，可能來自不同條件。', sources: [pro[0], con[0]].map((x) => ({ note: x.note, claims: [x.claim] })) });
  const knowledge = cards.filter((c) => c.kind === 'knowledge');
  if (knowledge.length >= 2)
    cards.push({ kind: 'hypothesis', title: '[MOCK] 綜合前兩張知識卡的假說', body: '[MOCK] 這是假說：前兩張知識卡可能有共同機制，需要設計對照實驗驗證。', sources: knowledge.slice(0, 2).flatMap((c) => c.sources) });
  for (const n of input.notes) {
    const g = n.gaps[0] ?? (n.claims.length === 0 || n.claims.every((c) => c.status === 'insufficient_evidence') ? `「${short(n.question)}」還沒有足夠證據` : null);
    if (g && cards.filter((c) => c.kind === 'gap').length < 3) cards.push({ kind: 'gap', title: `[MOCK] ${g.replace(/^\[MOCK\]\s*/, '').slice(0, 20)}？`, body: `[MOCK] ${g.replace(/^\[MOCK\]\s*/, '')}`, sources: [{ note: n.index, claims: [] }] });
  }
  const byText = new Map<string, number[]>();
  for (const n of input.notes) {
    const k = n.question.replace(/\s+/g, '').replace(/[？?。]$/, '');
    byText.set(k, [...(byText.get(k) ?? []), n.index]);
  }
  return { cards, duplicates: [...byText.values()].filter((g) => g.length >= 2) };
}

const est = (v: unknown) => Math.ceil(JSON.stringify(v).length / 4);

export const mockProvider: AIProvider = {
  id: 'mock',
  label: 'Mock（模擬，不呼叫模型）',
  isMock: true,
  implemented: true,
  async healthCheck() {
    return { ok: true, message: 'Mock provider 可用（不連網、不產生費用）' };
  },
  async generateStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
    let raw: unknown;
    switch (req.task) {
      case 'extract_keywords':
        raw = extractKeywords(req.input as ExtractKeywordsInput);
        break;
      case 'classify_purpose':
        raw = classify(req.input as ClassifyInput);
        break;
      case 'answer_question':
        raw = answer(req.input as AnswerInput);
        break;
      case 'propose_questions':
        raw = propose(req.input as ProposeInput);
        break;
      case 'follow_up':
        raw = followUp(req.input as FollowUpInput);
        break;
      case 'review_question':
        raw = review(req.input as ReviewInput);
        break;
      case 'synthesize':
        raw = synthesize(req.input as SynthesizeInput);
        break;
      case 'judge_support':
      case 'judge_claims':
        throw new Error('Mock 不做語意判斷：請在設定中改用 Gemini 或 Ollama');
    }
    const data = req.validate(raw);
    return {
      data,
      provider: 'mock',
      model: 'mock-rules-v0',
      isMock: true,
      inputTokens: est(req.input),
      outputTokens: est(raw),
      costUsd: 0,
    };
  },
  async embed(texts: string[]) {
    // 確定性假向量（字元雜湊），僅供介面測試
    return texts.map((t) => {
      const v = new Array(16).fill(0);
      for (let i = 0; i < t.length; i++) v[i % 16] += t.charCodeAt(i) / 1000;
      return v;
    });
  },
};
