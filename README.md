# Research Canvas

AI 證據導向研究工作台。以「研究問題」為基本單位：先建立可控的文獻池，再在白板上用便利貼提問、
於池內二次檢索、追溯原文證據，最後收斂成可驗證的研究構想。

> **目前版本：M2（免費 AI）＋M3 跨裝置同步**
> 文獻來自真實的 **PubMed** 與 **Europe PMC**（免費、不需帳號），可自動取得開放取用全文。
> AI 可用 **Google Gemini 免費層**（iPad／Mac／Windows，需自行申請免費金鑰）或 **Ollama**（Mac／Windows 本機）；
> 未設定時為 **MOCK 規則模擬**，介面會清楚標示。

### 接上免費 AI

1. 到 [Google AI Studio](https://aistudio.google.com/apikey) 用 Google 帳號按「Create API key」（免費，不需信用卡）。
2. 開啟本工具 →「設定」→ 貼上金鑰 →「連線測試」→ 選取 Gemini。
3. 免費層有每分鐘／每日次數上限；Google 可能用免費層內容改進產品，**機密資料請改用 Ollama**。
   金鑰只存在該裝置的瀏覽器，直接送到 Google。

Ollama：安裝後執行 `ollama pull qwen2.5:7b`，並設定 `OLLAMA_ORIGINS` 允許本網站。iPad 不能跑 Ollama，但可透過 Tailscale 連到家中的 Mac／PC，步驟見[架設說明](docs/SETUP.md#ipad-用-ollama)。

## 線上使用

部署在你自己的 Cloudflare（免費方案）：

- App：`https://researchcanvas.<你的子網域>.workers.dev`（iPad 用 Safari 開啟 → 分享 → 加入主畫面）
- 說明書網站：`https://researchcanvas-docs.<你的子網域>.workers.dev`
- 跨裝置同步：Cloudflare Worker＋D1，本機優先、離線可用，連線時自動同步

- [架設說明](docs/SETUP.md)：部署到 Cloudflare、跨裝置同步、安裝到 iPad／Mac／Windows、設定 Gemini 金鑰、Ollama（含 iPad 透過 Tailscale 連到家中電腦）
- [使用說明](docs/GUIDE.md)：從建立文獻池、白板提問、查證 ChatGPT 對話到匯出的完整流程

## 本機開發

需要 Node.js 20 以上。

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # 單元測試（證據閘門、Mock 流程、匯出入、PubMed/Europe PMC 解析、Gemini/Ollama adapter）
LIVE=1 npx vitest run tests/live.test.ts   # 連線真實 API 的測試（需網路）
npm run build      # 產生靜態 PWA 到 dist/
npm run preview    # 預覽建置結果
```

![M0 畫面](docs/screenshot.png)

第一次開啟時按「建立新專案」，輸入研究問題即可搜尋真實文獻；或按「載入 MOCK 示範專案」離線體驗。

### iPad / Mac / Windows

合併到 `main` 時 GitHub Actions 會自動部署 App 與說明書到 Cloudflare（第一次需設定 API Token，見[架設說明](docs/SETUP.md#1-第一次部署一次性)）。

## 可以做什麼

| 功能 | 說明 |
|---|---|
| 主題與檢索 | 自然語言問題 → 萃取概念／同義詞／MeSH／布林檢索式（可編輯）→ 篩選年份、綜述、排除詞 → 搜尋 PubMed + Europe PMC（以 PMID/DOI 去重）→ 勾選加入文獻池 |
| 開放全文 | 加入文獻池後自動從 Europe PMC 取得開放取用全文並依章節切段；沒有開放全文者標示「僅摘要」 |
| ChatGPT 對話匯入 | 貼上對話或上傳 `conversations.json`；每輪問答變成便利貼，回答中的引用逐筆到 PubMed／Europe PMC／Crossref 查證（一致／書目不符／可能虛構／資訊不足），並在原文中找出與每句主張相關的段落（標示全文或僅摘要）；使用 Gemini／Ollama 時，AI 另外判斷段落是支持、部分支持、相反或無關 |
| 原文查看器 | 依章節閱讀段落，從證據一鍵跳到原文並高亮引文，附 PubMed／Europe PMC／DOI 連結 |
| 文獻池 | 版本化；鎖定後再加入文獻會建立新版本，舊答案仍對應舊版本。顯示全文／僅摘要狀態 |
| 研究白板 | 拖拉便利貼、雙指或滾輪縮放、平移、拉線建立關聯、雙擊空白處新增、Delete 刪除、依目的排成四欄 |
| 問題便利貼 | 一張一個問題；在目前文獻池內二次檢索並回答，答案掛在該便利貼上，重新分析會保留舊版本 |
| 證據面板 | 結論分成「事實／作者解釋／AI 推論」；每條連到原文段落並高亮引文；數值表含單位、基準、條件、出處 |
| 證據安全閘門 | 引文必須逐字存在於池內段落（容許空白、全半形、標點差異），否則標「待查核／證據不足」；文獻資訊一律取自資料庫，不採用 AI 輸出 |
| 四種研究目的 | 建立地圖／找方法／找數字／找缺口；可多選，AI 建議以虛線顯示，手動設定不會被 AI 覆寫；「歸納目的」一次整理整個白板 |
| 儲存與同步 | 瀏覽器 IndexedDB 自動儲存（離線可用）；開啟同步後經 Cloudflare D1 跨裝置同步（最後修改為準）；匯出 JSON（可再匯入）與 Markdown |

## 文件

- [架設說明](docs/SETUP.md)
- [使用說明](docs/GUIDE.md)
- [系統架構](docs/ARCHITECTURE.md)
- [資料庫 Schema](docs/SCHEMA.md)
- [開發階段規劃](docs/ROADMAP.md)

## 目錄

```
docs/                 架構、schema、規劃、架設與使用說明（說明書網站的原稿）
docs-site/            說明書網站的 Cloudflare 設定（scripts/build-docs.mjs 產生）
worker/               Cloudflare Worker：同步 API（D1）＋提供 App 靜態檔
wrangler.toml         App Worker 設定
public/               PWA 圖示
scripts/make-icons.cjs 由 icon.svg 產生 PNG 圖示
src/
  domain/             型別（唯一真實來源）、四種研究目的定義
  db/                 Dexie schema、CRUD、匯出入
  ai/                 AIProvider 介面、提示詞、輸出驗證、Gemini／Ollama／Mock provider（Claude/GPT 預留）
  sources/            LiteratureSource 介面、PubMed、Europe PMC（含全文解析）、Mock 文獻庫、限速 HTTP
  evidence/           池內檢索、正規化比對、證據安全閘門
  services/           檢索、問題分析、目的歸納流程
  sync/               跨裝置同步（變更追蹤、上傳／下載、自動排程）
  mock/               虛構文獻與示範專案（全部標記 MOCK）
  components/         白板、文獻池、證據面板、對話框
tests/                Vitest 單元測試
```

## 技術選擇

全部為免費開源套件：Vite、React、TypeScript、React Flow（@xyflow/react, MIT）、Dexie（Apache-2.0）、
vite-plugin-pwa（MIT）、Vitest。不需要任何伺服器或付費服務；AI 使用 Gemini 免費層或本機 Ollama。
