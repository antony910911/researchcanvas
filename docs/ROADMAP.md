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

## M1 文獻（真實資料庫）

- `sources/pubmed.ts`：NCBI E-utilities（esearch → esummary/efetch），遵守 3 req/s（無 key）／10 req/s（有免費 key）
- `sources/europepmc.ts`：Europe PMC REST 搜尋 + OA 全文 XML（`fullTextXML`），XML 依 `<sec>`/`<p>` 切段並保存段落 ID
- DOI／PMID 去重、查詢編輯、年份／研究類型篩選、搜尋結果快取
- PDF 匯入（PDF.js 抽文字，保留頁碼與座標；掃描件標 `parse_failed`）
- 原文查看器（XML 段落 / PDF 頁面）與段落定位
- 驗收：以真實開放文獻建一個專案、≥10 篇文獻

## M2 證據（真實模型）

- 金鑰代理：Cloudflare Worker（免費層）或本機 Node 服務，瀏覽器不持有 key
- Adapter：Claude（Haiku 做檢索式／分類，Sonnet 做回答）、OpenAI、Gemini、Ollama（機密模式）
- 結構化輸出 + schema 驗證，失敗即停止並提示重試，不靜默切換
- 混合檢索：MiniSearch（BM25，開源）+ 向量（Ollama `bge-m3` 或雲端 embedding），RRF 融合、依目的做章節加權
- 目的分類改用 LLM（Mock 規則保留作離線 fallback 並標示）
- `modelRuns` 成本紀錄、預算上限、設定頁連線測試
- 驗收：無證據測試題不得產生引用；每個引用都能定位原文

## M3 驗證與同步

- 同步：Supabase 免費方案（Auth + Postgres + RLS）或自架 PocketBase；以 `updatedAt` + 墓碑做 last-write-wins，卡片位置與修訂跨裝置同步
- 斷線佇列、錯誤與重試、安全檢查（帳號隔離、金鑰不外洩）
- README 部署指引（Cloudflare Pages / GitHub Pages 免費託管）

## V2 知識收斂

- 合併重複問題、語意分群、矛盾檢查、缺口提示、研究假說
- 隱藏答案複習（對應「看過很快就忘」的痛點）
- 輸出技術地圖、參數庫（找數字卡片彙整）、研究構想，皆可回連原始卡片與證據
- OpenAlex 跨領域來源

## V3

- 有必要時 Capacitor 封裝或原生 App
