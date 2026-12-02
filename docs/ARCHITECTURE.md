# Research Canvas：系統架構

> 依《Research Canvas 開發規格 v1.0》整理。本文件描述目標架構與 M0 實際落地範圍；
> 標記「M0」者已實作，其餘為規劃。

## 1. 設計原則

| 原則 | 做法 |
|---|---|
| 以「研究問題」為基本單位 | 白板上每張便利貼 = 一個問題；答案、證據、目的分類都掛在問題上 |
| 證據優先、不可虛構 | 每項結論必須連到池內段落（chunk）；證據安全閘門比對原文，不符即標「待查核」 |
| 區分三種陳述 | `fact`（直接觀察／原文事實）、`author_interpretation`（作者解釋）、`ai_inference`（AI 推論） |
| 免費、開源、低成本 | 前端全部 MIT/Apache 套件；M0 不需要任何後端或付費服務 |
| Local-first | 資料先存在瀏覽器 IndexedDB，可完整匯出／匯入 JSON；同步延至 M3 |
| 模型可替換 | 所有 AI 呼叫經 `AIProvider` 介面；目前有 Gemini（免費層）、Ollama（本機）與明確標示的 Mock |
| 模擬資料明確標示 | Mock 文獻 ID 以 `MOCK-` 開頭、標題前綴 `[MOCK]`；Mock AI 輸出帶 `isMock: true` 並在 UI 顯示 MOCK 徽章 |

## 2. 與規格書的技術差異（刻意調整）

規格書建議 Next.js + Supabase + Vercel。考量「優先免費、開源、先不加付費服務」，M0 改為：

| 規格建議 | M0 採用 | 理由 |
|---|---|---|
| Next.js | **Vite + React + TypeScript** | 純靜態 PWA＋一個 Cloudflare Worker（同步 API），全部在 Cloudflare 免費方案內 |
| Supabase Postgres | **IndexedDB（Dexie）** + JSON 匯出 | 個人使用先不需帳號；schema 以 UUID + `ownerId` + `updatedAt` 設計，日後可直接映射到 Postgres |
| React Flow | **React Flow（@xyflow/react, MIT）** | 與規格一致；支援觸控縮放、平移、拖拉、連線 |
| Supabase Auth / RLS | 延至 M3 | 單機使用時沒有多帳號；開啟同步時才需要 |

M3 同步預定使用 Supabase 免費方案（或自架 PocketBase / Postgres）；Postgres 目標 schema 見 [SCHEMA.md](SCHEMA.md)。

## 3. 分層架構

```
┌──────────────────────────── PWA（瀏覽器，iPad / Mac / Windows）────────────────────────────┐
│ UI 層  components/                                                                           │
│   TopicDialog（自然語言 → 檢索式）  PoolPanel（文獻池）  Canvas（白板）  EvidencePanel（證據） │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ 應用服務層  services/                                                                         │
│   searchService（建立檢索、選入文獻池）  questionService（二次檢索 + 生成 + 閘門）             │
│   classifyService（四種目的歸納）                                                              │
├───────────────┬───────────────────────┬────────────────────────┬────────────────────────────┤
│ ai/           │ sources/              │ evidence/              │ db/                        │
│ AIProvider    │ LiteratureSource      │ 證據安全閘門           │ Dexie schema、repo、        │
│ - mock        │ - mock (M0)           │ 段落檢索（M0: 詞彙）   │ 匯出 JSON / Markdown        │
│ - claude (M2) │ - pubmed (M1 ✓)       │ 正規化比對             │                            │
│ - openai (M2) │ - europepmc (M1 ✓)    │                        │                            │
│ - gemini ✓    │ - openalex (V2)       │                        │                            │
│ - ollama ✓    │                       │                        │                            │
└───────────────┴───────────────────────┴────────────────────────┴────────────────────────────┘
                 │ M1：PubMed E-utilities / Europe PMC REST（皆免費、支援瀏覽器 CORS 直連，遵守速率限制）
                 │ M2：Gemini 免費層由瀏覽器直連（使用者自己的免費金鑰，只存本機）；Ollama 走本機。
                 │     付費模型（Claude / GPT）日後經「金鑰代理」呼叫，瀏覽器不持有付費金鑰。
```

### 3.1 AI Provider 介面（`src/ai/types.ts`）

規格要求統一 `generateStructured`、`embed`、`healthCheck`：

```ts
interface AIProvider {
  id: 'mock' | 'claude' | 'openai' | 'gemini' | 'ollama';
  isMock: boolean;
  healthCheck(): Promise<HealthStatus>;
  generateStructured<T>(req: { task: AITask; input: unknown; schema: Validator<T> }): Promise<StructuredResult<T>>;
  embed(texts: string[]): Promise<number[][]>;
}
```

- `task` 為 `extract_keywords` / `classify_purpose` / `answer_question`，供路由（快速模型 vs 深度模型）與成本紀錄使用。
- 所有輸出必須通過 schema 驗證；不合法時拋錯並提示重試，**不會靜默改用其他服務**。
- 每次呼叫寫入 `modelRuns`（provider、model、task、token、費用估計、錯誤），不記錄全文。

### 3.2 學術來源介面（`src/sources/types.ts`）

```ts
interface LiteratureSource {
  id: 'mock' | 'pubmed' | 'europepmc';
  search(query: SearchQuery): Promise<PaperRecord[]>;
  fetchFullText?(paper): Promise<FullTextResult>; // Europe PMC OA XML
}
```

### 3.3 二次檢索與證據流程（每張問題便利貼）

1. **問題解析**：AI 從問題萃取關鍵字（M0 Mock：規則式斷詞）。
2. **池內檢索**：以 `projectId + poolVersion` 強制過濾，只搜尋目前文獻池的段落。
   M0 為詞彙比對排名；M2 改為全文關鍵字 + 向量混合檢索（兩路各 20 段、融合後取 6–12 段）。
3. **生成**：模型只看到被選中的段落，輸出固定 JSON（claims / evidence / measurements / limitations）。
4. **證據安全閘門**（`src/evidence/gate.ts`，M0 已實作）：
   - 每個 evidence 的 `chunkId` 必須屬於當前文獻池版本；
   - `quote` 經正規化（全半形、空白、標點）後必須出現在該段原文中；
   - 失敗 → `verification = 'failed'`，相關 claim 標為「待查核／證據不足」；
   - 沒有任何證據的 claim 只能是 `ai_inference` 且標「證據不足」。
   - 字串比對只證明「引文存在」，不證明「支持結論」，因此每條 claim 另有人工審核狀態。

### 3.4 四種研究目的

依使用者筆記（2.2 四種目的）：

| 目的 | 讀什麼 | 優先檢索段落 | 完成標準 |
|---|---|---|---|
| 建立地圖 `map` | 回顧、高被引 | 摘要、圖、綜述 | 能畫出技術分支圖 |
| 找方法 `method` | 做過同一件事的論文 | 方法、補充資料 | 能照著做一次 |
| 找數字 `number` | 圖表與表格 | 結果、表格、正文 | 數值、單位、基準、條件、出處齊全 |
| 找缺口 `gap` | 討論與限制 | 討論、限制、未來工作 | 一張問題清單 |

卡片可多標籤；每個標籤記錄來源（`ai` 建議或 `user` 手動），手動設定的不會被 AI 覆寫。
目的也會影響檢索時的章節加權（例如「找方法」加權 methods 段落）。

## 4. 平台與 PWA

- `vite-plugin-pwa` 產生 manifest 與 service worker，可在 iPad Safari「加入主畫面」。
- 白板：雙指縮放、單指平移、拖拉卡片、拉線建立關聯；另有按鈕（縮放、置中）作為替代操作。
- 版面：桌面三欄；窄螢幕（iPad 直向）側欄改為可收合抽屜。
- 離線：App 殼與本機資料可離線使用；AI 與文獻搜尋需網路（M1 起）。

## 5. 安全與隱私

- M0 不連任何外部服務，資料只在本機瀏覽器。
- Gemini 免費層：金鑰由使用者自行申請、只存在該裝置的 localStorage，以 `x-goog-api-key` 標頭直接送到 Google（不放網址、不經其他伺服器）。
  決策理由：免費層金鑰沒有帳單風險，且不需架設伺服器即可在 iPad 使用；代價是共用電腦上可能被讀取，設定頁已提示。
  Google 可能使用免費層內容改進產品 → 機密資料請用 Ollama。
- 付費模型（日後）：API key 存在金鑰代理端，不進瀏覽器。
- 每次 AI 呼叫記錄於 `modelRuns`（任務、模型、token 數、成功與否，不記錄正文）。
- 匯出檔為使用者自行保管的 JSON；匯入時以 schema 版本檢查。

## 6. 部署與同步（M3）

```
瀏覽器（iPad / Mac / Windows）                     Cloudflare（使用者自己的帳號，免費方案）
┌───────────────────────────────┐   HTTPS   ┌──────────────────────────────────────────┐
│ App（PWA）                     │ ───────▶ │ Worker「researchcanvas」                   │
│ IndexedDB（主要資料，離線可用）  │           │  /api/sync/*  → 驗證同步金鑰 → D1          │
│ Dexie hooks：_mt、墓碑          │ ◀─────── │  其他路徑     → 靜態檔（App 本體）          │
│ sync/engine：上傳→下載          │           ├──────────────────────────────────────────┤
└───────────────────────────────┘           │ D1「researchcanvas」：records 表            │
                                            │ Worker「researchcanvas-docs」：說明書網站   │
                                            └──────────────────────────────────────────┘
```

- `records(seq, user, tbl, id, mt, del, data)`：每筆本機資料一列；`seq` 為伺服器變更序號（下載游標），`(user, tbl, id)` 唯一。
- 上傳：`mt` 較新才寫入（`INSERT OR REPLACE … WHERE NOT EXISTS (… mt >= ?)`），每次最多 40 筆（D1 免費層每次呼叫的查詢數限制）。
- 下載：`seq > 游標`，每頁 300 筆；本機 `_mt` 較新或有較新墓碑時不覆蓋。
- 套用雲端資料的交易會標記為 remote，hooks 不會把它記成本機修改。
- 上傳游標往前重疊 5 秒，避免漏掉跨越游標才提交的交易；重複上傳的舊資料會被伺服器略過。
- 驗證：`Authorization: Bearer <同步金鑰>`，與 Worker 祕密變數 `SYNC_TOKENS`（`名稱:金鑰`，逗號分隔）比對 SHA-256；名稱用來區隔資料。
