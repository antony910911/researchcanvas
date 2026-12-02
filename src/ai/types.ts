import type { ClaimKind, KeywordSet, Purpose, Section } from '../domain/types';

export type ProviderId = 'mock' | 'claude' | 'openai' | 'gemini' | 'ollama';
export type AITask = 'extract_keywords' | 'classify_purpose' | 'answer_question';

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
