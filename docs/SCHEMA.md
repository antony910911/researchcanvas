# 資料庫 Schema

M0 使用瀏覽器 IndexedDB（Dexie，定義於 `src/db/db.ts`）。所有主鍵為 UUID，所有紀錄帶
`ownerId`（M0 固定為 `local`）與 `createdAt / updatedAt`，以便 M3 映射到 Postgres 並做同步。
TypeScript 型別定義在 `src/domain/types.ts`，為唯一真實來源。

## 1. 實體關係

```
projects 1─* searchRuns
projects 1─* poolEntries *─1 papers 1─* chunks
projects 1─* questions 1─* answers（版本化、只增不改）
projects 1─* edges（question ↔ question）
projects 1─* modelRuns
```

## 2. 資料表（M0 / IndexedDB）

| 表 | 主要欄位 | 索引 | 說明 |
|---|---|---|---|
| `projects` | id, name, topic, currentPoolVersion, poolLocked, ownerId | `updatedAt` | 研究專案 |
| `searchRuns` | id, projectId, naturalLanguage, keywords{concepts,synonyms,mesh}, booleanQuery, source, filters{yearFrom,yearTo,studyTypes,include,exclude}, resultPaperIds[], ranAt, isMock | `projectId` | 保存每次檢索的查詢字串、資料庫、日期、篩選條件 |
| `papers` | id, source, externalIds{pmid,pmcid,doi}, title, authors[], journal, year, abstract, fullTextStatus, isMock | `source`, `externalIds.pmid`, `externalIds.doi` | 文獻後設資料；`fullTextStatus` = `full_text`/`abstract_only`/`none`/`parse_failed` |
| `chunks` | id, paperId, section, ordinal, text, page?, xmlParagraphId?, textHash | `paperId` | 原文段落；`section` = abstract/introduction/methods/results/discussion/limitations/supplementary/other |
| `poolEntries` | id, projectId, paperId, poolVersion, addedAt | `projectId`, `[projectId+poolVersion]`, `[projectId+paperId]` | 文獻池；版本鎖定後新增文獻會開新版本（含前版全部文獻） |
| `questions` | id, projectId, text, x, y, purposes[{purpose,source}], keywords[], userNotes, reviewStatus, latestAnswerId? | `projectId` | 便利貼本體；`reviewStatus` = `unreviewed`/`in_review`/`verified`/`needs_check` |
| `answers` | id, questionId, poolVersion, provider, model, isMock, retrievalQuery, claims[], evidence[], measurements[], limitations[], gaps[], createdAt | `questionId` | 每次分析一個新版本，**舊版本不會被改寫** |
| `edges` | id, projectId, source, target, label? | `projectId` | 知識關聯 |
| `modelRuns` | id, projectId, provider, model, task, inputTokens, outputTokens, costUsd, ok, error?, isMock, at | `projectId`, `at` | 成本與錯誤紀錄（不記正文） |

### 2.1 Answer 內嵌結構（規格書「每張問題卡輸出：固定 JSON schema」）

```ts
Claim {
  id; text;
  kind: 'fact' | 'author_interpretation' | 'ai_inference';
  evidenceIds: string[];
  relation: 'supports' | 'refutes' | 'context';
  status: 'ok' | 'insufficient_evidence' | 'needs_check';   // 由證據閘門決定
}
Evidence {
  id; paperId; chunkId; quote; section; page: number|null;
  pmid: string|null; doi: string|null;
  textScope: 'full_text' | 'abstract';
  verification: 'verified_quote' | 'failed' ;                  // 由證據閘門決定
  verificationNote?: string;
  quoteStart?: number; quoteEnd?: number;                     // 在 chunk 原文中的位置，供高亮
}
Measurement { id; value: number|null; unit: string|null; baseline: string|null; conditions: string|null; evidenceId: string|null }
```

## 3. 目標 Postgres schema（M3 同步用，草案）

對應規格書清單：projects、search_runs、papers、project_papers（pool_version）、documents、chunks、
questions、answers、claims、evidence、claim_evidence、edges、jobs、model_runs。

```sql
create table projects (id uuid primary key, owner_id uuid not null references auth.users,
  name text not null, topic text, current_pool_version int not null default 1,
  pool_locked boolean not null default false, created_at timestamptz default now(), updated_at timestamptz default now());

create table search_runs (id uuid primary key, project_id uuid references projects on delete cascade,
  natural_language text, keywords jsonb, boolean_query text, source text, filters jsonb,
  result_paper_ids uuid[], ran_at timestamptz, is_mock boolean default false);

create table papers (id uuid primary key, source text, pmid text, pmcid text, doi text,
  title text, authors text[], journal text, year int, abstract text,
  full_text_status text check (full_text_status in ('full_text','abstract_only','none','parse_failed')),
  is_mock boolean default false, unique (pmid), unique (doi));

create table project_papers (project_id uuid references projects on delete cascade,
  paper_id uuid references papers, pool_version int, added_at timestamptz default now(),
  primary key (project_id, paper_id, pool_version));

create table documents (id uuid primary key, paper_id uuid references papers, kind text, -- pdf | xml
  storage_path text, sha256 text, parse_status text);

create table chunks (id uuid primary key, paper_id uuid references papers, document_id uuid references documents,
  section text, ordinal int, text text, normalized_text text, page int, bbox jsonb, xml_paragraph_id text,
  text_hash text, embedding vector(1024), tsv tsvector);

create table questions (id uuid primary key, project_id uuid references projects on delete cascade,
  text text, x real, y real, purposes jsonb, keywords text[], user_notes text, review_status text,
  created_at timestamptz, updated_at timestamptz);

create table answers (id uuid primary key, question_id uuid references questions on delete cascade,
  pool_version int, provider text, model text, is_mock boolean, retrieval_query text,
  limitations jsonb, gaps jsonb, created_at timestamptz);            -- 只 insert，不 update

create table claims (id uuid primary key, answer_id uuid references answers on delete cascade,
  text text, kind text check (kind in ('fact','author_interpretation','ai_inference')),
  relation text, status text);

create table evidence (id uuid primary key, answer_id uuid references answers on delete cascade,
  paper_id uuid references papers, chunk_id uuid references chunks, quote text, section text, page int,
  quote_start int, quote_end int, text_scope text, verification text, verification_note text);

create table claim_evidence (claim_id uuid references claims on delete cascade,
  evidence_id uuid references evidence on delete cascade, primary key (claim_id, evidence_id));

create table measurements (id uuid primary key, answer_id uuid references answers on delete cascade,
  value double precision, unit text, baseline text, conditions text, evidence_id uuid references evidence);

create table edges (id uuid primary key, project_id uuid references projects on delete cascade,
  source uuid references questions on delete cascade, target uuid references questions on delete cascade, label text);

create table jobs (id uuid primary key, project_id uuid, kind text, status text, progress real,
  error text, created_at timestamptz, updated_at timestamptz);

create table model_runs (id uuid primary key, project_id uuid, provider text, model text, task text,
  input_tokens int, output_tokens int, cost_usd numeric, ok boolean, error text, is_mock boolean, at timestamptz);
```

RLS：所有含 `project_id` 的表以 `exists (select 1 from projects p where p.id = project_id and p.owner_id = auth.uid())` 隔離。

## 4. 匯出格式

- **JSON**（`research-canvas-export` v1）：專案下所有表的完整內容，可再匯入。
- **Markdown**：每張問題卡一節，列出目的、結論（附類型標籤）、證據原文摘句與來源、驗證狀態、使用者筆記。
