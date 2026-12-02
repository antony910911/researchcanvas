# 開發階段規劃

原則：每一階段都要能實際操作與驗證，再進下一階段；不為未驗證功能加付費服務。

## M0 基礎（本 PR）

- [x] 架構、schema、目錄、階段規劃文件
- [x] Vite + React + TS PWA 骨架（manifest、service worker、iPad 加入主畫面圖示）
- [x] IndexedDB 資料層（Dexie），JSON 匯出／匯入、Markdown 匯出
- [x] 研究白板：拖拉便利貼、縮放、平移、建立／刪除關聯、位置自動儲存
- [x] 主題設定：自然語言 → （Mock）關鍵字與布林檢索式 → 可編輯 → 搜尋 Mock 文獻庫
- [x] 文獻池：選入、版本鎖定（鎖定後新增會產生新版本）、全文狀態、MOCK 標記
- [x] 問題便利貼：新增、編輯、刪除、四種目的（多選、手動優先）
- [x] 池內二次檢索（詞彙比對）+ Mock 回答 + **證據安全閘門**（真的會比對原文）
- [x] 證據面板：事實／作者解釋／AI 推論分開顯示、原文段落高亮、驗證狀態、人工審核、個人筆記
- [x] 全白板「AI 歸納目的」（Mock 規則式）
- [x] AI Provider adapter 介面 + Mock；Claude/GPT/Gemini/Ollama 為未實作 stub
- [x] 單元測試：證據閘門、Mock provider、檢索、匯出入
- 刻意不做：登入、同步、真實 API、PDF

## M1 文獻（真實資料庫）（已完成）

- [x] `sources/pubmed.ts`：NCBI E-utilities（esearch → efetch XML），依相關性排序，遵守 3 次/秒（填入免費 API key 可到 10 次/秒）
- [x] `sources/europepmc.ts`：Europe PMC REST 搜尋（含摘要、PMCID）＋ 開放全文 JATS XML 依 `<sec>`/`<p>` 切段，保留段落 ID
- [x] 合併來源：PubMed + Europe PMC 同時搜尋，以 PMID / DOI 去重
- [x] 篩選：年份、只看綜述、排除詞、筆數
- [x] 加入文獻池後自動取開放全文；沒有開放全文者維持「僅摘要」並記錄原因；取全文只新增段落，不改寫既有段落
- [x] 原文查看器：依章節列出段落、從證據跳到原文並高亮引文，附 PubMed / Europe PMC / DOI 連結
- [x] 限速、逾時、429/5xx 退避重試
- [x] 單篇查詢（PMID / DOI / 標題）：供下一階段的文獻核實使用
- 移到 M1.6：PDF 匯入（PDF.js 抽文字，保留頁碼與座標；掃描件標 `parse_failed`）
- 驗收：以真實開放文獻建一個專案、≥10 篇文獻

## M1.5 ChatGPT 對話匯入與文獻核實（已完成）

目標：把過去在 ChatGPT 問過的內容「倒回」白板，並逐條核實，解決「看過就忘、不知真假」。

1. **匯入**：貼上對話文字，或上傳 ChatGPT 匯出檔（`conversations.json`，解析 `mapping` 節點樹取出使用者／助理輪次）。原始對話完整保存，不改寫。
2. **拆成便利貼**：AI 把對話拆成「問題 → 主張」：每個使用者問題一張便利貼，助理回答中的每個主張成為該卡的 claim（標記來源為「ChatGPT 對話」，類型一律先標為 *未核實的外部主張*）。
   Mock 階段以規則拆分（每輪問答一張卡、依句子拆主張）；M2 接上真實模型後改為語意拆分。
3. **抽出引用**：以規則抓 DOI、PMID、PMCID，再由 AI 抓出書目式引用（作者、年份、標題）。
4. **核實文獻是否存在**（不需 AI，直接查資料庫）：
   - PMID → efetch；DOI → Europe PMC `DOI:`；只有標題 → Europe PMC `TITLE:` 搜尋並以字串相似度比對（門檻約 0.9），再核對年份與第一作者。
   - 結果分四級：**已找到且書目一致**／**找到但書目不一致**（例如年份或作者錯，列出差異）／**找不到，可能是虛構文獻**／**無法判定**（資訊不足）。
5. **核實主張內容**：已找到的文獻自動加入文獻池（新版本），
   - 有開放全文 → 在全文中檢索並高亮能回答該問題的段落；
   - 只有摘要 → 只在摘要中核對，卡片明確標示「僅摘要核實」；
   - 都找不到支持段落 → 標「原文未見支持」，不自動判定為錯，交由人工審核。
   證據一律經過既有的證據安全閘門（引文必須逐字存在於池內段落）。
6. **呈現**：便利貼上顯示核實摘要（例如「3 篇引用：2 篇已找到、1 篇可能虛構」），證據面板逐條列出 ChatGPT 原句、對應原文段落、差異說明。

實作狀態：
- [x] 解析 `conversations.json`（沿 `current_node` 取使用者看到的分支）與貼上文字（You said / ChatGPT said、User/Assistant、我/ChatGPT）
- [x] 抽出 DOI、PMID、PMCID、PubMed 連結、參考文獻列表書目（標題、年份、第一作者、編號）、文中引用（[n]、作者年份）
- [x] 核實：PubMed（PMID）→ Europe PMC（PMCID／DOI／標題）→ Crossref（DOI／書目，涵蓋非生醫期刊）；四級結果＋差異說明
- [x] 只有「作者, 年份」而沒有書目者標「資訊不足」，不替 ChatGPT 補造書目
- [x] 找到的文獻加入文獻池、取開放全文，在原文中找出與主張最相關的句子（經證據閘門逐字比對），標「全文」或「僅摘要」，並顯示字面相關度
- [x] 便利貼徽章（ChatGPT、引用數、一致／不符／可能虛構），證據面板逐條核實，Markdown 匯出
- [x] M2：以真實模型判斷「段落是否支持主張」（支持／部分支持／相反／無關），引文仍經證據閘門
- 待做：以真實模型做語意拆分（目前仍依句子規則拆分）

## M1.6 PDF 匯入

- PDF.js 抽文字，保留頁碼與座標；掃描件標 `parse_failed`；Files（iPad）匯入

## M2 證據（真實模型）（進行中）

第一步：只接免費模型（本階段）
- [x] Gemini API 免費層 adapter：瀏覽器直連，使用者自己的金鑰只存本機；可選模型、每分鐘呼叫上限；429 依 `retryDelay` 自動等待
- [x] Ollama adapter（Mac／Windows 本機，資料不離開電腦）；連線測試會提示 `ollama pull` 與 `OLLAMA_ORIGINS`
- [x] 各任務提示詞（`ai/prompts.ts`）：只輸出 JSON、引文必須逐字複製、缺值填 null
- [x] 結構化輸出 + schema 驗證，失敗即停止並提示，不靜默切換到 Mock
- [x] ChatGPT 匯入：真實模型判斷前 3 段是否支持主張；新增「原文與主張相反」；模型改寫的引文不採用
- [x] 設定頁：取得金鑰步驟、免費層限制與隱私說明；頂列顯示目前 AI
- [x] iPad 用 Ollama：連到另一台電腦（Tailscale https 網址），偵測 https／http 混合內容並提示
- [x] 架設說明（docs/SETUP.md）與使用說明（docs/GUIDE.md）
- 驗收（需使用者填入金鑰）：以真實文獻池回答問題，每個引用都能定位原文

之後
- 付費模型：Claude（Haiku 做檢索式／分類，Sonnet 做回答）、OpenAI，經金鑰代理（Cloudflare Worker 免費層或本機 Node 服務），瀏覽器不持有付費金鑰
- 混合檢索：MiniSearch（BM25，開源）+ 向量（Ollama `bge-m3` 或雲端 embedding），RRF 融合、依目的做章節加權
- 目的分類改用 LLM（Mock 規則保留作離線 fallback 並標示）
- `modelRuns` 成本紀錄（已記錄 token 數）、預算上限
- 驗收：無證據測試題不得產生引用；每個引用都能定位原文

## M3 同步與部署（進行中）

- [x] 部署到 Cloudflare：App＋同步 API 為一個 Worker（靜態檔＋`/api/*`），說明書為另一個 Worker，各有獨立網址；GitHub Actions 自動部署（D1 不存在時自動建立並套用 migration）
- [x] 同步：Cloudflare D1；以同步金鑰（Worker 祕密變數 `SYNC_TOKENS`）辨識使用者，不需註冊帳號
- [x] 本機優先：Dexie hooks 記錄每筆修改時間 `_mt` 與刪除墓碑；連線時上傳／下載，`_mt` 較新者為準（last-write-wins）；離線照常使用
- [x] 自動同步時機：開啟、回到前景、恢復連線、修改後 4 秒、每分鐘；頂列顯示狀態
- [ ] 選用 Cloudflare Access 登入保護（iPad 主畫面 App 登入體驗待驗證）
- [ ] R2 存放 PDF（M1.6 PDF 匯入後）
- [ ] 欄位層級合併（目前以整筆資料為單位）

## V2 知識收斂

- 合併重複問題、語意分群、矛盾檢查、缺口提示、研究假說
- 隱藏答案複習（對應「看過很快就忘」的痛點）
- 輸出技術地圖、參數庫（找數字卡片彙整）、研究構想，皆可回連原始卡片與證據
- OpenAlex 跨領域來源

## V3

- 有必要時 Capacitor 封裝或原生 App
