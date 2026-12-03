import type { ReviewItem } from '../ai/types';
import type { ReviewerId } from './reviewers';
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
  /** 專案所在的資料夾（只用來分類顯示） */
  folder?: string;
  /** 研究主題便利貼在白板上的位置與寬度（使用者拖過才有） */
  topicX?: number;
  topicY?: number;
  topicW?: number;
  /** 研究目的（想用這個研究做什麼），問題引擎產生第一輪問題時使用 */
  aim?: string;
}

export type SourceId = 'mock' | 'pubmed' | 'europepmc' | 'openalex' | 'pubmed+europepmc' | 'crossref' | 'pdf' | 'epo';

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
  /** 從 Grabit 匯入的 PDF：Grabit 檔案 id */
  grabitFileId?: number | null;
  /** 最近一次存到 Grabit 的時間 */
  grabitSavedAt?: number | null;
  /** 專利（來自 EPO 專利資料庫）才有 */
  patent?: PatentInfo | null;
}

export interface PatentInfo {
  /** 公開號拆成國別、號碼、種類碼，例如 EP、1234567、A1 */
  country: string;
  number: string;
  kind: string;
  /** 專利家族 id：同一發明在不同國家的申請共用 */
  familyId: string | null;
  applicants: string[];
  inventors: string[];
  /** 公開日 YYYY-MM-DD */
  pubDate: string | null;
}

export type Section =
  | 'abstract'
  | 'introduction'
  | 'methods'
  | 'results'
  | 'discussion'
  | 'limitations'
  | 'supplementary'
  | 'claims'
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

/** 探索狀態：不是每個問題都要有答案，可以標記先停在這裡 */
export type ExploreStatus = 'open' | 'confirmed' | 'insufficient' | 'to_verify' | 'dropped';

/** AI 提出的問題建議（還沒放上白板，或追問建議） */
export interface QuestionSuggestion {
  text: string;
  purpose: Purpose;
  /** 為什麼值得問（AI 的理由，屬於 AI 推論） */
  why: string;
}

export interface Question extends Base {
  projectId: ID;
  text: string;
  x: number;
  y: number;
  purposes: PurposeTag[];
  keywords: string[];
  /** keywords 是根據哪段問題文字萃取的（文字沒變就沿用，省一次 AI 呼叫） */
  keywordsFor?: string;
  keywordsMock?: boolean;
  /** 「為這張便利貼補檢索」用過的檢索式（問題文字沒變就沿用，省一次 AI 呼叫） */
  noteSearch?: { for: string; booleanQuery: string; concepts: string[]; synonyms: string[] };
  userNotes: string;
  reviewStatus: ReviewStatus;
  latestAnswerId: ID | null;
  /** 由 ChatGPT 對話匯入的卡片才有 */
  importCheck?: ImportCheck;
  /** 便利貼顏色（#rrggbb）；未設定時用預設黃色 */
  color?: string;
  /** 便利貼大小（使用者拉過才有） */
  w?: number;
  h?: number;
  /** 探索狀態（未設定＝尚未探索） */
  explore?: ExploreStatus;
  /** 這張便利貼是 AI 提出的問題：第一輪或追問 */
  origin?: { by: 'ai_first_round' | 'ai_follow_up' | 'ai_review' | 'ai_auto' | 'ai_synthesis'; why: string; isMock: boolean; parentId?: ID; role?: ReviewerId };
  /** 根據某個答案產生的追問建議（同一個答案只問一次 AI） */
  followUps?: { answerId: ID; items: QuestionSuggestion[]; isMock: boolean; /** 換一批之前看過的建議 */ seen?: string[] };
  /** 審查小組的意見（問題、答案與角色都沒變就沿用，不再問 AI） */
  reviews?: { key: string; items: ReviewItem[]; isMock: boolean; at: number };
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
  /** AI 判斷引用的原文是否支持這個結論（L3）；引文存在與否另由 status 表示 */
  support?: { verdict: 'supports' | 'partial' | 'contradicts' | 'unrelated'; rationale: string };
  /** 結論裡出現、但引用的原文段落裡找不到的數字（數值核對，L4） */
  unmatchedNumbers?: string[];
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
  /** 找段落的方式：只用關鍵字，或關鍵字 + 語意向量 */
  retrievalMode?: 'keyword' | 'hybrid';
  retrievalNote?: string | null;
  /** 支持度判斷（L3）：用哪個模型判斷；失敗時記錄原因 */
  supportCheck?: { provider: string; model: string } | { error: string } | null;
  /** 回答當時的問題文字：之後問題改過就標成需要重新查核 */
  questionText?: string;
  /** 回答當時文獻池裡的段落數：之後補上全文（段落變多）就標成需要重新查核 */
  chunkCount?: number;
  /** 回答時交給 AI 看的段落 id 與文字雜湊 */
  passages?: { chunkId: ID; textHash: string }[];
  claims: Claim[];
  evidence: Evidence[];
  measurements: Measurement[];
  limitations: string[];
  gaps: string[];
  createdAt: number;
}

/**
 * 知識收斂產生的卡片（知識、矛盾、假說、未解問題）。
 * 只新增、不覆寫既有便利貼；每張都連回來源便利貼、當時的答案版本與證據。
 */
export type InsightKind = 'knowledge' | 'conflict' | 'hypothesis' | 'gap';

export interface InsightSource {
  questionId: ID;
  /** 收斂當時用的答案版本（之後重新回答也不會改到這裡） */
  answerId: ID | null;
  /** 引用該答案裡的哪些結論、證據 */
  claimIds: ID[];
  evidenceIds: ID[];
}

export interface InsightCard extends Base {
  projectId: ID;
  kind: InsightKind;
  title: string;
  body: string;
  sources: InsightSource[];
  /** 來源結論都是「證據已比對」才是 ok；有待查核或證據不足的來源就是 partial；假說與缺口沒有直接證據 */
  evidenceLevel: 'ok' | 'partial' | 'none';
  x: number;
  y: number;
  w?: number;
  h?: number;
  /** 同一次收斂產生的卡片共用 */
  synthesisId: ID;
  provider: string;
  model: string;
  isMock: boolean;
  /** 使用者自己的補充或修改 */
  userNotes?: string;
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

// ---------------- ChatGPT 對話匯入（M1.5） ----------------

export interface ChatImport extends Base {
  projectId: ID;
  source: 'chatgpt';
  format: 'export_json' | 'pasted_text';
  title: string;
  /** 原始對話全文（逐字保存，不改寫） */
  rawText: string;
  conversationCreatedAt: number | null;
}

export type RefStatus = 'pending' | 'verified' | 'mismatch' | 'not_found' | 'unverifiable' | 'error';

export interface ImportedRef {
  id: ID;
  /** ChatGPT 原文中的書目字串 */
  raw: string;
  doi?: string;
  pmid?: string;
  pmcid?: string;
  title?: string;
  year?: number;
  firstAuthor?: string;
  number?: number;
  status: RefStatus;
  foundIn: 'pubmed' | 'europepmc' | 'crossref' | null;
  diffs: string[];
  note: string;
  /** 找到時，對應文獻池中的文獻 */
  paperId: ID | null;
}

export type ClaimVerdict =
  | 'pending'
  | 'passage_full_text' // 在全文中找到相關段落
  | 'passage_abstract' // 只在摘要中找到相關段落
  | 'no_passage' // 引用文獻存在，但原文未見相關段落
  | 'contradicted' // AI 判斷原文與主張相反（需人工確認）
  | 'refs_not_found' // 引用的文獻都找不到或可能虛構
  | 'no_citation'; // ChatGPT 沒有為這句話提供出處

export interface ImportedClaim {
  id: ID;
  /** ChatGPT 原句（逐字） */
  text: string;
  refIds: ID[];
  /** cited = 句中明確引用；answer = 句中沒標出處，改在整段回答所列文獻中比對 */
  scope: 'cited' | 'answer' | 'none';
  verdict: ClaimVerdict;
  evidence: Evidence | null;
  /** 關鍵字重疊比例（0–1），只代表字面相關，不代表支持 */
  matchScore: number;
  /** 真實模型對「段落是否支持主張」的判斷（Mock 模式不產生）；一律需人工確認 */
  judgement?: ClaimJudgement;
}

export interface ClaimJudgement {
  verdict: 'supports' | 'partial' | 'contradicts' | 'unrelated' | null;
  rationale: string;
  provider: string;
  model: string;
  /** 模型給的引文未逐字存在於原文，已改用該段落中字面最相關的句子 */
  quoteReplaced?: boolean;
  /** AI 判斷失敗時的錯誤訊息（此時結果僅為字面比對） */
  error?: string;
}

export interface ImportCheck {
  importId: ID;
  pairIndex: number;
  answerText: string;
  splitMethod: 'rules';
  refs: ImportedRef[];
  claims: ImportedClaim[];
  checkedAt: number | null;
}
