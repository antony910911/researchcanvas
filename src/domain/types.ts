// 領域模型：唯一真實來源。對應 docs/SCHEMA.md。

export type ID = string;
export const LOCAL_OWNER = 'local';

interface Base {
  id: ID;
  ownerId: string;
  createdAt: number;
  updatedAt: number;
}

export interface Project extends Base {
  name: string;
  topic: string;
  currentPoolVersion: number;
  /** 鎖定後，新增文獻會建立新的池版本 */
  poolLocked: boolean;
}

export type SourceId = 'mock' | 'pubmed' | 'europepmc' | 'pubmed+europepmc' | 'pdf';

export interface KeywordSet {
  concepts: string[];
  synonyms: string[];
  mesh: string[];
}

export interface SearchFilters {
  yearFrom: number | null;
  yearTo: number | null;
  studyTypes: string[];
  include: string;
  exclude: string;
}

export interface SearchRun extends Base {
  projectId: ID;
  naturalLanguage: string;
  keywords: KeywordSet;
  booleanQuery: string;
  source: SourceId;
  filters: SearchFilters;
  resultPaperIds: ID[];
  ranAt: number;
  isMock: boolean;
}

export type FullTextStatus = 'full_text' | 'abstract_only' | 'none' | 'parse_failed';

export interface Paper extends Base {
  source: SourceId;
  externalIds: { pmid: string | null; pmcid: string | null; doi: string | null };
  title: string;
  authors: string[];
  journal: string;
  year: number | null;
  abstract: string;
  fullTextStatus: FullTextStatus;
  isMock: boolean;
  /** 最近一次嘗試取得全文的時間與結果說明 */
  fullTextCheckedAt?: number | null;
  fullTextNote?: string | null;
}

export type Section =
  | 'abstract'
  | 'introduction'
  | 'methods'
  | 'results'
  | 'discussion'
  | 'limitations'
  | 'supplementary'
  | 'other';

export interface Chunk {
  id: ID;
  paperId: ID;
  section: Section;
  ordinal: number;
  text: string;
  page: number | null;
  xmlParagraphId: string | null;
  textHash: string;
}

export interface PoolEntry {
  id: ID;
  ownerId: string;
  projectId: ID;
  paperId: ID;
  poolVersion: number;
  addedAt: number;
}

export type Purpose = 'map' | 'method' | 'number' | 'gap';

export interface PurposeTag {
  purpose: Purpose;
  /** ai = AI 建議（可被重新歸納覆寫），user = 使用者手動設定（AI 不會覆寫） */
  source: 'ai' | 'user';
  isMock?: boolean;
}

export type ReviewStatus = 'unreviewed' | 'in_review' | 'verified' | 'needs_check';

export interface Question extends Base {
  projectId: ID;
  text: string;
  x: number;
  y: number;
  purposes: PurposeTag[];
  keywords: string[];
  userNotes: string;
  reviewStatus: ReviewStatus;
  latestAnswerId: ID | null;
}

export type ClaimKind = 'fact' | 'author_interpretation' | 'ai_inference';

export interface Claim {
  id: ID;
  text: string;
  kind: ClaimKind;
  evidenceIds: ID[];
  relation: 'supports' | 'refutes' | 'context';
  /** 由證據閘門決定，模型輸出不可直接設定 */
  status: 'ok' | 'insufficient_evidence' | 'needs_check';
}

export interface Evidence {
  id: ID;
  paperId: ID;
  chunkId: ID;
  quote: string;
  section: Section;
  page: number | null;
  pmid: string | null;
  doi: string | null;
  textScope: 'full_text' | 'abstract';
  verification: 'verified_quote' | 'failed';
  verificationNote?: string;
  quoteStart?: number;
  quoteEnd?: number;
}

export interface Measurement {
  id: ID;
  value: number | null;
  unit: string | null;
  baseline: string | null;
  conditions: string | null;
  evidenceId: ID | null;
}

export interface Answer {
  id: ID;
  ownerId: string;
  questionId: ID;
  poolVersion: number;
  provider: string;
  model: string;
  isMock: boolean;
  retrievalQuery: string[];
  claims: Claim[];
  evidence: Evidence[];
  measurements: Measurement[];
  limitations: string[];
  gaps: string[];
  createdAt: number;
}

export interface Edge extends Base {
  projectId: ID;
  source: ID;
  target: ID;
  label: string;
}

export interface ModelRun {
  id: ID;
  ownerId: string;
  projectId: ID;
  provider: string;
  model: string;
  task: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  ok: boolean;
  error: string | null;
  isMock: boolean;
  at: number;
}

export const uid = (): ID =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : 'id-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
