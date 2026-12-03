import type { ReviewerId } from '../domain/reviewers';
import type { ClaimKind, KeywordSet, Purpose, QuestionSuggestion, Section } from '../domain/types';

export type ProviderId = 'mock' | 'claude' | 'openai' | 'gemini' | 'ollama' | 'handoff';
export type AITask = 'extract_keywords' | 'classify_purpose' | 'answer_question' | 'judge_support' | 'judge_claims' | 'synthesize' | 'propose_questions' | 'follow_up' | 'review_question';

export interface HealthStatus {
  ok: boolean;
  message: string;
}

/** 輸出驗證器：不合法時拋出錯誤 */
export type Validator<T> = (value: unknown) => T;

export interface StructuredRequest<T> {
  task: AITask;
  input: unknown;
  validate: Validator<T>;
}

export interface StructuredResult<T> {
  data: T;
  provider: ProviderId;
  model: string;
  isMock: boolean;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface AIProvider {
  id: ProviderId;
  label: string;
  isMock: boolean;
  /** M0 只有 mock 已實作 */
  implemented: boolean;
  healthCheck(): Promise<HealthStatus>;
  generateStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>>;
  embed(texts: string[]): Promise<number[][]>;
}

// ---- 各任務的輸入／輸出契約 ----

export interface ExtractKeywordsInput {
  text: string;
}
export interface ExtractKeywordsOutput extends KeywordSet {
  booleanQuery: string;
}

export interface ClassifyInput {
  question: string;
}
export interface ClassifyOutput {
  purposes: Purpose[];
  rationale: string;
}

/** 提供給模型的段落：只有 chunkId 與原文，模型看不到也不能自訂文獻後設資料 */
export interface Passage {
  chunkId: string;
  section: Section;
  text: string;
}
export interface AnswerInput {
  question: string;
  /** 檢索用關鍵字 */
  keywords: string[];
  purposes: Purpose[];
  passages: Passage[];
}
export interface AnswerOutput {
  claims: { text: string; kind: ClaimKind; relation: 'supports' | 'refutes' | 'context'; evidenceRefs: number[] }[];
  /** evidenceRefs 指向此陣列的索引 */
  evidence: { chunkId: string; quote: string }[];
  measurements: { value: number | null; unit: string | null; baseline: string | null; conditions: string | null; evidenceRef: number | null }[];
  limitations: string[];
  gaps: string[];
}

/** 判斷原文段落是否支持某個主張（用於 ChatGPT 匯入核實） */
export interface JudgeInput {
  claim: string;
  passages: Passage[];
}
/** 一次判斷一個答案裡所有結論：每個結論只看它自己引用的段落 */
export interface JudgeClaimsInput {
  claims: { index: number; text: string; passages: Passage[] }[];
}
export interface JudgeClaimsOutput {
  judgements: { index: number; verdict: SupportVerdict; rationale: string }[];
}
export type SupportVerdict = 'supports' | 'partial' | 'contradicts' | 'unrelated';

/** 知識收斂：把多張便利貼的問題與結論整合成知識、矛盾、假說與未解問題 */
export interface SynthesizeInput {
  topic: string;
  notes: {
    index: number;
    question: string;
    userNotes: string;
    claims: { index: number; text: string; status: 'ok' | 'insufficient_evidence' | 'needs_check'; relation: 'supports' | 'refutes' | 'context'; support: SupportVerdict | null; quotes: string[] }[];
    gaps: string[];
  }[];
}
export interface SynthesizeOutput {
  cards: { kind: 'knowledge' | 'conflict' | 'hypothesis' | 'gap'; title: string; body: string; sources: { note: number; claims: number[] }[] }[];
  /** 問的是同一件事的便利貼（便利貼編號） */
  duplicates: number[][];
}

export interface JudgeOutput {
  verdict: 'supports' | 'partial' | 'contradicts' | 'unrelated';
  chunkId: string | null;
  /** 從段落逐字複製的引文 */
  quote: string | null;
  rationale: string;
}

/** 問題引擎：依主題、研究目的與初步檢索到的文獻，提出第一輪問題 */
export interface ProposeInput {
  topic: string;
  aim: string;
  /** 初步檢索到的文獻（只有標題與摘要開頭） */
  papers: { title: string; year: number | null; snippet: string }[];
  /** 白板上已經有的問題，避免重複 */
  existing: string[];
}
export interface ProposeOutput {
  questions: QuestionSuggestion[];
}

/** 問題引擎：依一個問題的答案提出追問 */
export interface FollowUpInput {
  topic: string;
  question: string;
  claims: { text: string; kind: ClaimKind; status: string }[];
  gaps: string[];
  existing: string[];
  /** 「換一批」時，上一批（以及更早）的建議，這次要提不同的 */
  avoid?: string[];
}
export interface FollowUpOutput {
  questions: QuestionSuggestion[];
}

/** 問題引擎第二步：多個審查角色一起審一張便利貼（一次呼叫） */
export interface ReviewInput {
  topic: string;
  aim: string;
  question: string;
  /** 目前答案的結論（還沒有答案時是空的） */
  claims: { text: string; kind: ClaimKind; status: string }[];
  gaps: string[];
  roles: { id: string; label: string; lens: string }[];
  existing: string[];
}
export interface ReviewItem {
  role: ReviewerId;
  /** 1–3 點審查意見 */
  comments: string[];
  /** 這個角色建議再問的一個問題（可能沒有） */
  question: QuestionSuggestion | null;
}
export interface ReviewOutput {
  reviews: ReviewItem[];
}
