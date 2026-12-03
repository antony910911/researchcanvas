# 架設說明書

這份說明帶你從零把 Research Canvas 架起來：部署到 Cloudflare、裝到 iPad／Mac／Windows、開啟跨裝置同步、申請並填好各種金鑰，最後接上 Grabit。
不需要寫程式，照著按就好。第一次全部做完大約 30 分鐘；只做「必要」的部分約 10 分鐘。

本工具由兩部分組成，全部放在**你自己的 Cloudflare 帳號、免費方案**內：

| 部分 | 網址（部署後） | 內容 |
|---|---|---|
| App | `https://researchcanvas.<你的子網域>.workers.dev` | 研究工作台本體＋跨裝置同步（Worker＋D1 資料庫）＋專利資料轉送 |
| 說明書 | `https://researchcanvas-docs.<你的子網域>.workers.dev` | 本說明與[使用說明](GUIDE.md) |

`<你的子網域>` 是你 Cloudflare 帳號的 workers.dev 子網域（Grabit 用的同一個）。想換成自己的網域見[第 8 節](#8-自訂網域選用)。

之後每次合併 PR，GitHub 會自動測試、建置並部署這兩個網址，不用再手動操作。

目錄

- [0. 開始前：要準備的帳號與金鑰](#0-開始前要準備的帳號與金鑰)
- [1. 第一次部署（一次性）](#1-第一次部署一次性)
- [2. 安裝到 iPad／Mac／Windows](#2-安裝到-ipadmacwindows)
- [3. 開啟跨裝置同步](#3-開啟跨裝置同步)
- [4. 設定 AI：Gemini 免費金鑰](#4-設定-aigemini-免費金鑰)
- [5. 設定 AI：Ollama（Mac／Windows 本機）](#5-設定-aiollamamacwindows-本機)
- [iPad 用 Ollama](#ipad-用-ollama)
- [6. 文獻與專利資料庫金鑰（OpenAlex、NCBI、EPO）](#6-文獻與專利資料庫金鑰openalexncbiepo)
- [7. 串接 Grabit（選用）](#7-串接-grabit選用)
- [8. 自訂網域（選用）](#8-自訂網域選用)
- [9. 加一層登入保護（選用）](#9-加一層登入保護選用)
- [10. 資料、備份與免費額度](#10-資料備份與免費額度)
- [11. 疑難排解](#11-疑難排解)

---

## 0. 開始前：要準備的帳號與金鑰

全部免費，都不需要信用卡。

| 項目 | 必要嗎 | 用途 | 去哪申請 | 填在哪裡 |
|---|---|---|---|---|
| GitHub 帳號 | **必要** | 放程式碼、自動部署 | <https://github.com> | — |
| Cloudflare 帳號 | **必要** | 放 App、同步資料庫 | <https://dash.cloudflare.com/sign-up> | — |
| Cloudflare API Token＋Account ID | **必要**（一次） | 讓 GitHub 幫你部署 | 第 1.1、1.2 節 | GitHub 的 Secrets（第 1.3 節） |
| 同步金鑰 | 要跨裝置才需要 | 辨識你的同步資料 | App 自動產生（第 3 節） | App 自動處理 |
| Gemini API 金鑰 | 建議 | AI 拆關鍵字、回答問題、判斷證據 | [Google AI Studio](https://aistudio.google.com/apikey)（第 4 節） | App → 設定 → AI 模型 → Gemini |
| OpenAlex API key | 建議 | 跨學科文獻檢索有自己的額度 | [openalex.org](https://openalex.org)（第 6.1 節） | App → 設定 → 文獻資料庫 |
| NCBI API key＋email | 選填 | PubMed 查得更快 | [NCBI 帳號](https://www.ncbi.nlm.nih.gov/account/)（第 6.2 節） | App → 設定 → 文獻資料庫 |
| EPO Consumer Key＋Secret | 要查專利才需要 | 全球專利檢索、請求項 | [developers.epo.org](https://developers.epo.org/)（第 6.3 節） | App → 設定 → 文獻資料庫 |
| Grabit 網址＋金鑰（`gbt_` 開頭） | 選用 | 從 Grabit 匯入 PDF、把文獻存回 Grabit | 你的 Grabit →「個人設定 → 外部連線金鑰」（第 7 節） | App → 設定 → Grabit |
| Ollama | 選用 | 本機 AI，資料不出電腦 | <https://ollama.com/download>（第 5 節） | App → 設定 → AI 模型 → Ollama |

不填任何 AI 金鑰也能用：AI 可以選「轉交給 AI 助手」（把提示複製到你自己的 ChatGPT／Claude，再貼回答案），或「Mock」離線示範。PubMed、Europe PMC 不需要任何金鑰。

> **如果你不是 antony910911 本人**：先在 GitHub 打開 <https://github.com/antony910911/researchcanvas> 按右上 **Fork** 複製一份到自己的帳號，下面所有 `antony910911/researchcanvas` 的網址都換成你自己的 `你的帳號/researchcanvas`。Fork 後到 **Actions** 分頁按一次 **I understand my workflows, go ahead and enable them**。

**金鑰的共通原則**：所有金鑰只存在你自己的瀏覽器（開啟同步且勾選「連 API 金鑰也同步」時，也會存在你自己的 Cloudflare）。像密碼一樣對待：不要貼在公開的地方、不要在共用電腦上儲存；外流時到申請的網站刪掉、重新產生一把即可。

---

## 1. 第一次部署（一次性）

約 5 分鐘。你需要做的是：建立一把 Cloudflare API Token，把它和帳號 ID 存到 GitHub，然後按一次部署。
D1 資料庫、資料表、兩個 Worker 都由部署流程自動建立。

### 1.1 建立 Cloudflare API Token

1. 登入 Cloudflare → 右上角頭像 → **My Profile** → 左側 **API Tokens**（或直接開 <https://dash.cloudflare.com/profile/api-tokens>）。
2. 按 **Create Token** → 在 **Edit Cloudflare Workers** 那一列按 **Use template**。
3. 在 **Permissions** 最下面按 **+ Add more**，加一列：**Account** ｜ **D1** ｜ **Edit**。
4. **Account Resources**：選 **Include** ｜ 你的帳號。
   **Zone Resources**：選 **Include** ｜ **All zones**（之後要用自訂網域才需要；不用也可選特定網域）。
5. 按 **Continue to summary** → **Create Token**，**複製 Token**（只會顯示這一次）。

### 1.2 找到 Account ID

Cloudflare 首頁 → 左側 **Workers & Pages** → 右側欄位 **Account ID** → 複製。
（或網址列 `dash.cloudflare.com/` 後面那串 32 碼英數字。）

第一次用 Workers 的帳號，**Workers & Pages** 首頁會請你設定一個 workers.dev 子網域（例如你的英文名字），設好一次即可。

### 1.3 存到 GitHub

1. 打開 <https://github.com/antony910911/researchcanvas/settings/secrets/actions>（repo → **Settings** → **Secrets and variables** → **Actions**）。
2. 按 **New repository secret**，新增兩個：

   | Name | Secret |
   |---|---|
   | `CLOUDFLARE_API_TOKEN` | 1.1 複製的 Token |
   | `CLOUDFLARE_ACCOUNT_ID` | 1.2 複製的 Account ID |

### 1.4 部署

1. 打開 <https://github.com/antony910911/researchcanvas/actions/workflows/deploy.yml>。
2. 按右側 **Run workflow** → **Run workflow**。
3. 約 2–3 分鐘後出現綠色勾勾。點進該次執行，頁面下方的 **Summary** 會列出 App 與說明書的網址。

> 也可以在 Cloudflare → **Workers & Pages** 看到 `researchcanvas`（App）與 `researchcanvas-docs`（說明書），以及 **Storage & Databases → D1** 裡的 `researchcanvas` 資料庫。

部署完成後，不需要再到 Cloudflare 設定任何東西；同步、專利轉送都已經在 App 的 Worker 裡。

---

## 2. 安裝到 iPad／Mac／Windows

開啟 App 網址後「加入主畫面／安裝」，就會像 App 一樣全螢幕開啟，也能離線打開（文獻搜尋、AI 與同步需要網路）。

| 裝置 | 步驟 |
|---|---|
| iPad／iPhone | 用 **Safari** 開網址 → 分享按鈕 → **加入主畫面** |
| Mac（Safari 17+） | 選單 **檔案 → 加入 Dock** |
| Mac／Windows（Chrome／Edge） | 網址列右側的 **安裝** 圖示（或選單 → 安裝 Research Canvas） |

更新：網站更新後，重新開啟 App 會自動載入新版（必要時關掉再開一次）。設定視窗左下角會顯示目前的版本。

---

## 3. 開啟跨裝置同步

研究資料平常存在每台裝置自己的瀏覽器裡（離線也能用），開啟同步後會在連上網路時自動與你的 Cloudflare D1 上傳／下載。
兩台裝置改到同一筆資料時，**以最後修改的為準**。

同步用一把「同步金鑰」辨識你（像是只有你知道的長密碼），不需要另外註冊帳號。**同一把同步金鑰可以用在任意多台裝置**，每台都會看到同一份資料。

### 3.1 第一台裝置：按一下

開 App → **設定** → **跨裝置同步** → 按 **在這台裝置開啟同步**。

App 會產生一把同步金鑰，並把它的雜湊（不是金鑰本身）登記在你的 Cloudflare D1。之後只有這把金鑰能讀寫同步資料，別人再按也登記不了。不需要到 Cloudflare 設定任何東西。

### 3.2 其他裝置：打開連結

1. 在第一台裝置按 **複製連結給其他裝置**，用 AirDrop、LINE（傳給自己）或密碼管理工具送到另一台。
2. 在另一台裝置打開那個連結。App 會自動開啟同步、下載所有專案、文獻和白板，完成後兩邊內容一致。
3. 第三台、第四台也一樣：打開同一個連結就好。

連結長得像 `https://你的網址/#sync=金鑰`。`#` 後面的部分瀏覽器不會送到伺服器，App 讀到後也會立刻從網址列清掉。
不方便傳連結時，也可以在 **進階** 裡按 **複製金鑰**，到另一台的 **進階** 貼上金鑰再勾 **開啟同步**。

### 3.3 設定與 API 金鑰要不要一起同步

跨裝置同步設定下方有兩個勾選框：

| 勾選框 | 預設 | 同步什麼 |
|---|---|---|
| **一併同步設定** | 勾選 | AI 模型、Ollama 網址、目前使用的 AI、資料庫設定（NCBI email）、Grabit 網址與存檔資料夾 |
| **連 API 金鑰也同步** | **不勾** | Gemini、NCBI、OpenAlex、EPO 的金鑰與 Grabit 金鑰 |

**API 金鑰預設不同步**，所以每台裝置要各自填一次金鑰（第 4、6、7 節）。原因是金鑰在雲端是以明文存在你自己的 Cloudflare D1（只有拿得到同步金鑰的人讀得到）。
想換裝置時不用再填一次，就在**已經填好金鑰的那台**勾選「連 API 金鑰也同步」，再按 **立即同步**；其他裝置同步後會自動帶入。
某台裝置沒有填某把金鑰時，不會蓋掉另一台已經填好的金鑰。

外觀、字型與同步設定本身不會同步，每台裝置各自設定。

### 3.4 進階：改用 Cloudflare 祕密變數

想讓好幾個人各自同步（資料互不相通），或想自己管理金鑰時：

1. App 設定 → 跨裝置同步 → **進階** → **產生新金鑰** → **複製金鑰**。
2. Cloudflare → **Workers & Pages** → **researchcanvas** → **Settings** → **Variables and Secrets** → **+ Add**：**Type** 選 **Secret**，**Variable name** 填 `SYNC_TOKENS`，**Value** 填 `antony:金鑰`（多人用逗號分開，例如 `antony:金鑰A,lab:金鑰B`）→ **Deploy**。
3. 回到 App 按 **連線測試** → 勾選 **開啟同步**。

設了 `SYNC_TOKENS` 之後以它為準，3.1 登記的金鑰就不再使用。

### 同步的時機與狀態

- 開啟 App、回到前景、恢復網路、修改後約 4 秒、以及每分鐘一次。也可以按設定裡的 **立即同步**。
- 頂列狀態：**☁ 已同步**（綠）、**☁ 同步中…**、**☁ 離線**（修改先存本機，連線後自動補上）、**☁ 同步失敗**（滑鼠移上去或點開設定看原因）、**☁ 只存在這台**（還沒開啟同步）。

### 安全

- 同步金鑰（和「給其他裝置的連結」）等同密碼：拿到的人可以讀寫你的研究資料。只傳給自己，不要貼在公開的地方。
- 金鑰外流時：用 3.4 設定新的 `SYNC_TOKENS`，每台裝置換成新金鑰。換金鑰後會重新完整同步一次（資料不會遺失）。
  （用 3.1 登記的金鑰要換掉時，到 Cloudflare D1 的 `sync_keys` 資料表刪掉那一列，再重新按一次「在這台裝置開啟同步」。）
  若曾勾選「連 API 金鑰也同步」，也請一併到各網站重新產生 API 金鑰。
- 資料存在你自己的 Cloudflare 帳號，傳輸全程 HTTPS。

---

## 4. 設定 AI：Gemini 免費金鑰

最簡單、iPad 也能用。

1. 用 Google 帳號登入 [Google AI Studio → API keys](https://aistudio.google.com/apikey)，按 **Create API key**。不需要信用卡。
2. 複製以 `AIza` 開頭的金鑰。
3. 開啟 App → 右上 **設定** → **AI 模型** → Gemini 區塊貼上金鑰 → **連線測試**。
   成功後會自動列出可用模型，並選好建議的 Flash 模型。
4. 點選 **Google Gemini（免費層）** 的圓鈕。頂列會顯示「AI: Gemini」。

免費層須知

- 有每分鐘與每日次數上限（Flash 約每分鐘 10 次）。設定頁的「每分鐘最多呼叫次數」預設 8，超過上限時會自動等待重試。
- 某個模型當天額度用完時，App 會暫時改用其他 Gemini 模型（各模型額度分開算）；全部用完才會跳出「轉交給 AI 助手」視窗，不會偷偷改用 Mock。
- Google 可能使用免費層的輸入內容改進產品（可能有人工審閱）。**未發表數據、病人資料等機密內容請用 Ollama。**
- 金鑰只存在該裝置的瀏覽器，直接送到 Google；請勿在共用電腦上儲存。
- 若金鑰外流，到 AI Studio 刪除該金鑰再建立新的即可。

### 不想申請金鑰：轉交給 AI 助手

設定 → AI 模型 → 選 **轉交給 AI 助手（ChatGPT／Claude 等）**。每次要用 AI 時，App 會整理好提示讓你一鍵複製，貼到你已經在用的 AI 助手，再把它的回覆貼回來。不需要任何金鑰，但每一步都要手動複製貼上。貼回來的內容一樣要通過證據閘門與來源檢查。

---

## 5. 設定 AI：Ollama（Mac／Windows 本機）

模型跑在你自己的電腦上，完全免費、資料不出電腦。建議 16 GB 記憶體以上。

### 5.1 安裝與下載模型

1. 到 <https://ollama.com/download> 下載安裝並開啟 Ollama。
2. 打開終端機（Mac：「終端機」；Windows：「PowerShell」），下載模型：

   ```bash
   ollama pull qwen2.5:7b
   ```

   `qwen2.5:7b` 中英文都不錯、約 5 GB。電腦較弱可改 `qwen2.5:3b`，較強可用 `qwen2.5:14b`；在設定頁「模型名稱」填同樣的名字。

### 5.2 允許本網站呼叫 Ollama

Ollama 預設只接受本機網頁的呼叫，要把 App 的網址加入允許清單（**只填到網域，不含路徑**；用了自訂網域就填自訂網域）。設定頁的 Ollama 區塊會顯示已代入目前網址的指令，可直接複製：

**Mac**（終端機）：

```bash
launchctl setenv OLLAMA_ORIGINS "https://researchcanvas.<你的子網域>.workers.dev"
```

**Windows**（PowerShell）：

```powershell
setx OLLAMA_ORIGINS "https://researchcanvas.<你的子網域>.workers.dev"
```

設定後**完全結束 Ollama 再重新開啟**（Mac：選單列的 Ollama 圖示 → Quit；Windows：右下角系統匣圖示 → Quit）。

> 也在本機用 `npm run dev` 開發的話，可以用逗號加上：`"https://researchcanvas.<你的子網域>.workers.dev,http://localhost:5173"`。
> Mac 的 `launchctl setenv` 重開機後會失效，重開機後需再執行一次（或改用下方 5.4 的永久設定）。

### 5.3 在本工具中設定

設定 → Ollama 區塊：網址 `http://localhost:11434`、模型 `qwen2.5:7b` → **連線測試** → 點選 Ollama 的圓鈕。

**Mac 請用 Chrome 或 Edge 開本工具。** 網站是 https，Safari 會擋下對 `http://localhost` 的呼叫（Chrome／Edge／Firefox 允許）。
Chrome 第一次可能詢問「允許存取區域網路上的裝置」，請按允許。
一定要用 Safari 的話，照下一節設定 Tailscale，改用 https 網址。

### 5.4 Mac 永久設定（選用）

建立開機時自動設定環境變數的 LaunchAgent：

```bash
cat > ~/Library/LaunchAgents/ollama.env.plist <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>ollama.env</string>
  <key>ProgramArguments</key><array>
    <string>/bin/sh</string><string>-c</string>
    <string>launchctl setenv OLLAMA_ORIGINS "https://researchcanvas.<你的子網域>.workers.dev"; launchctl setenv OLLAMA_HOST "0.0.0.0:11434"</string>
  </array>
  <key>RunAtLoad</key><true/>
</dict></plist>
EOF
launchctl load ~/Library/LaunchAgents/ollama.env.plist
```

（`OLLAMA_HOST` 那段是給 iPad 連線用的；不需要 iPad 可以刪掉。）Windows 的 `setx` 本來就是永久設定。

---

## iPad 用 Ollama

**iPad 本身跑不動 Ollama**（iPadOS 不能執行這類本機伺服器）。做法是讓家裡或辦公室一台**開著的 Mac／PC** 跑 Ollama，iPad 透過網路連過去。

為什麼需要 Tailscale：本網站是 **https**，瀏覽器不允許 https 網頁呼叫 `http://192.168.x.x` 這種網址（「混合內容」，iPad Safari 一律擋）。
[Tailscale](https://tailscale.com)（個人免費）可以在你的裝置之間建立私人網路，並替那台電腦發一個 **https** 網址，同時也讓 iPad 在外面（4G／咖啡廳）也連得到家裡的電腦。

### 步驟

**在跑 Ollama 的電腦上：**

1. 完成上面第 5 節（安裝 Ollama、下載模型、設定 `OLLAMA_ORIGINS`）。
2. 讓 Ollama 接受來自其他裝置的連線，設定 `OLLAMA_HOST` 後**重新啟動 Ollama**：

   - Mac：`launchctl setenv OLLAMA_HOST "0.0.0.0:11434"`
   - Windows：`setx OLLAMA_HOST "0.0.0.0:11434"`

   （新版 Ollama 桌面程式的 Settings 裡也有「Expose Ollama to the network」開關，效果相同。）
3. 安裝 [Tailscale](https://tailscale.com/download) 並登入。
4. 在 Tailscale 管理頁 <https://login.tailscale.com/admin/dns> 確認 **MagicDNS** 開啟，並按 **Enable HTTPS**（只需一次）。
5. 在終端機執行（把 Ollama 包成 https，並在背景持續執行）：

   ```bash
   tailscale serve --bg 11434
   ```

   Mac 若是從 App Store 安裝 Tailscale，指令改為：
   `/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg 11434`

   畫面會顯示一個網址，例如 `https://my-mac.tail1234.ts.net/`。記下來。
6. 電腦設定為**不要自動睡眠**（Mac：系統設定 → 能源 → 防止自動睡眠；Windows：設定 → 電源），否則 iPad 會連不到。

**在 iPad 上：**

1. App Store 安裝 **Tailscale**，用**同一個帳號**登入，打開連線。
2. 開啟本工具 → 設定 → Ollama 區塊：
   - 網址：第 5 步的 `https://my-mac.tail1234.ts.net`（不加 `:11434`）
   - 模型：`qwen2.5:7b`
3. **連線測試** → 成功後點選 Ollama 的圓鈕。

> 不想裝 Tailscale 的替代做法：在那台電腦上用 `npm run dev -- --host` 開啟本工具，iPad 用 `http://電腦IP:5173` 開啟、Ollama 網址填 `http://電腦IP:11434`。
> 兩者都是 http 就不會被擋，但只能在同一個 Wi-Fi 使用、無法離線安裝，而且資料與正式網址分開存放（見第 10 節）。

### 安全提醒

- `OLLAMA_HOST=0.0.0.0` 會讓同一網路的其他裝置也能使用你的 Ollama。只在家裡或可信任的網路這樣設定；在公共 Wi-Fi 上請關閉 Ollama 或改回預設。
- Tailscale Serve 的網址只有你 Tailscale 網路內的裝置連得到，不會公開到網際網路（不要用 `tailscale funnel`，那會公開）。

---

## 6. 文獻與專利資料庫金鑰（OpenAlex、NCBI、EPO）

PubMed、Europe PMC 不需要任何金鑰就能用。下面三把金鑰都免費，填在 App → **設定** → **文獻資料庫**，每台裝置各填一次（或照 3.3 開啟金鑰同步）。

### 6.1 OpenAlex API key（建議填）

OpenAlex 是跨學科的文獻資料庫（約 2.5 億筆，含工程、環境等 PubMed 沒收的期刊）。沒有 key 時，同一個網路（例如整間學校、公司）的所有人每天共用約 100 次檢索，很快就會用完。

1. 到 <https://openalex.org> 右上角 **Log in／Sign up**，用 email 或 Google 帳號免費註冊。
2. 登入後到帳號的 **Settings**（設定）頁，找到 **API key**，複製下來。
3. 貼到 App → 設定 → 文獻資料庫 → **OpenAlex API key**。

### 6.2 NCBI API key 與 email（選填）

可以把 PubMed 的速率上限從每秒 3 次提高到 10 次，大量搜尋或抓很多篇時比較順。

1. 到 <https://www.ncbi.nlm.nih.gov/account/> 註冊或登入（可用 Google 帳號）。
2. 右上角帳號名稱 → **Account Settings** → 往下找到 **API Key Management** → **Create an API Key** → 複製。
3. 貼到 App → 設定 → 文獻資料庫 → **NCBI API key**。**聯絡 email** 選填，只會送給 NCBI。

### 6.3 EPO 專利金鑰（Consumer Key／Secret，查專利才需要）

EPO（歐洲專利局）的 Open Patent Services（OPS）免費，收錄美國、中國、日本、台灣、歐洲、WIPO 等全球專利，每週 4 GB 流量。

1. 到 <https://developers.epo.org/> 按 **Register**，選免費的（non-paying）方案註冊，到信箱收信啟用帳號。
2. 登入後進 **My Apps** → **Add a new App**，App 名稱隨意（例如 `research-canvas`），勾選 OPS 產品 → 建立。
3. 點開剛建立的 App，複製 **Consumer Key** 與 **Consumer Secret**。
4. 貼到 App → 設定 → 文獻資料庫 → **EPO Consumer Key**、**EPO Consumer Secret**。
5. 之後在搜尋的「資料庫」選 **EPO 專利** 就能找專利；EP、WO 專利還能抓請求項當證據。

EPO 不允許網頁直接呼叫，所以 App 會經由你自己的 Cloudflare Worker 轉送（部署時已自動設定好）。金鑰每次查詢時帶過去、只用來向 EPO 換登入憑證，Worker 不會儲存。
因此用 `npm run dev` 在本機開啟時，要在 設定 → 跨裝置同步 → 進階 的「同步伺服器網址」填雲端 App 網址，專利查詢才會通。

---

## 7. 串接 Grabit（選用）

Grabit 是你自己架的檔案庫。串接後可以從 Grabit 挑 PDF 加入文獻池，也可以把文獻（書目、摘要、原文段落）存回 Grabit。

1. 打開你的 Grabit → **個人設定** → **外部連線金鑰** → 產生一把金鑰（`gbt_` 開頭），複製下來。
2. 打開 Research Canvas → **設定** → **Grabit（檔案庫）**：
   - **Grabit 網址**：例如 `https://grabit.<你的子網域>.workers.dev`（或 Grabit 的自訂網域；只填到網域）
   - **金鑰**：剛剛複製的 `gbt_…`
   - **存檔資料夾**（選填）：例如 `文獻/Research Canvas`，不填就照 Grabit 的歸檔規則
3. 按 **測試連線**。成功會顯示你的名字和角色；接著可在 **存到哪個雲端空間** 選要存到哪個空間（不選就照 Grabit 的預設）。

權限

- 金鑰的權限和你在 Grabit 裡的角色一樣：**檢視者**只能匯入 PDF；要 **存到 Grabit** 需要**編輯者**以上。
- 金鑰只存在這個瀏覽器，只會送到你填的 Grabit 網址。Grabit 網址與資料夾會跟著「一併同步設定」到其他裝置，金鑰則要各台各填（或照 3.3 開啟金鑰同步）。
- 下拉選單顯示「這個 Grabit 版本還不能選空間」時，表示 Grabit 需要更新，其他功能照常可用。

使用方式（從 Grabit 匯入 PDF、存到 Grabit）見[使用說明](GUIDE.md#和-grabit-串接雙向)。

---

## 8. 自訂網域（選用）

想用自己的網址（例如 `rc.你的網域.com` 與 `docs.rc.你的網域.com`），網域需已加入 Cloudflare（Grabit 的網域就可以）：

1. Cloudflare → **Workers & Pages** → **researchcanvas** → **Settings** → **Domains & Routes** → **+ Add** → **Custom domain** → 輸入 `rc.你的網域.com` → **Add domain**。
2. 對 **researchcanvas-docs** 做同樣的事，輸入 `docs.rc.你的網域.com`（或任何你喜歡的子網域）。
3. 幾分鐘後即可用新網址開啟。原本的 workers.dev 網址仍然可用。

注意

- 換網址後，瀏覽器會把它當成另一個地方：**本機資料不會自動搬過去**。先在舊網址開啟同步，再到新網址設定同一把金鑰，資料就會同步下來。
- 用 Ollama 的話，`OLLAMA_ORIGINS` 要改成新網址。

---

## 9. 加一層登入保護（選用）

同步金鑰已經能保護資料。若想讓 App 網址本身也要登入（例如 email 收一次性驗證碼），可以用 Cloudflare Access（50 人以內免費）：

1. Cloudflare → **Workers & Pages** → **researchcanvas** → **Settings** → **Domains & Routes** → workers.dev 那一列（或自訂網域）的 **⋯** → **Enable Cloudflare Access**。
2. 依畫面進入 **Zero Trust** → **Access → Applications** → 編輯剛建立的應用程式 → **Policies**：Action **Allow**，Include **Emails** 填你的 email。
3. 登入方式預設是 **One-time PIN**（email 收驗證碼）。

已知限制：iPad「加入主畫面」的 App 與 Safari 的登入狀態不共用，登入過期時可能需要在 App 內重新登入，有時會卡住。**建議先不開，有需要再加。**

---

## 10. 資料、備份與免費額度

- 開啟同步後，資料同時存在各裝置與你的 Cloudflare D1；沒開同步時只在該裝置的瀏覽器裡。
- 仍建議偶爾 **匯出 JSON** 備份（也可以用來把資料交給別人或搬到另一個網址）。
- 不同網址（workers.dev、自訂網域、`http://localhost:5173`）在瀏覽器中是分開存放的。

Cloudflare 免費方案（個人研究用量遠低於上限）

| 項目 | 免費額度 | 本工具的用量 |
|---|---|---|
| Workers 請求 | 每天 10 萬次 | 每次同步 2 次以上；一次大量上傳每 40 筆 1 次 |
| D1 儲存 | 5 GB | 一篇全文約數十 KB～數百 KB |
| D1 寫入 | 每天 10 萬列 | 加入 30 篇全文約數千列 |
| D1 讀取 | 每天 500 萬列 | 很少 |
| 靜態檔（App、說明書） | 不計次數 | — |

超過額度時當天的同步會失敗（頂列顯示同步失敗），資料仍保存在本機，隔天自動恢復，不會產生費用。

---

## 11. 疑難排解

| 狀況 | 原因與解法 |
|---|---|
| 部署失敗：Authentication error | `CLOUDFLARE_API_TOKEN` 貼錯或權限不足（確認有 Workers Scripts Edit 與 D1 Edit）；重新建立 Token 並更新 GitHub secret |
| 部署失敗：workers.dev subdomain | 帳號還沒有 workers.dev 子網域：Cloudflare → Workers & Pages 首頁依提示設定一次 |
| 部署跳過、Summary 說缺少 secrets | 1.3 的兩個 secret 尚未設定 |
| 同步：這個網站還沒開啟同步 | 先在第一台裝置按「在這台裝置開啟同步」（3.1） |
| 同步：這個網站已經在別台裝置開過同步 | 到那台裝置按「複製連結給其他裝置」，在這台打開那個連結（3.2） |
| 同步：同步金鑰錯誤 | 這台的金鑰和第一台不同：在第一台按「複製連結給其他裝置」，在這台打開連結 |
| 同步：這個網址沒有同步伺服器 | 在 localhost 或其他網址開啟時，設定裡的「同步伺服器網址」要填 Cloudflare 上的 App 網址 |
| 同步：無法連線 | 離線，或網址打錯；連線後會自動再試 |
| 兩台內容不一樣 | 各按一次「立即同步」；仍不同就看頂列是否有同步失敗 |
| 新裝置同步後沒有 API 金鑰 | 正常：金鑰預設不同步。在已填好金鑰的裝置勾「連 API 金鑰也同步」並按立即同步，或在這台各填一次（3.3） |
| 有幾筆資料太大，沒辦法同步 | 單筆資料超過上限（通常是很長的全文），其他資料照常同步；那幾筆只存在原本的裝置 |
| 開啟後還是舊版 | 關掉 App（或分頁）再開一次；仍舊版就清除該網站資料（**先確認已同步或已匯出 JSON**） |
| Gemini「金鑰無效」 | 重新從 AI Studio 複製，確認開頭是 `AIza`、前後沒有空白 |
| Gemini「免費額度已達上限」 | 等一分鐘（每分鐘上限）或明天（每日上限）；可降低每分鐘呼叫次數、改用 Flash-Lite，或用「轉交給 AI 助手」 |
| Gemini「無法使用這個模型」（例如 no longer available to new users） | Google 有時會讓舊模型不再開放給新金鑰。程式會自動改用這把金鑰可用的模型並重試；也可以到設定按「連線測試」，它會實際試著生成一次，並改選能用的模型 |
| Ollama「無法連線」 | Ollama 沒開、網址打錯、或（另一台電腦）沒設定 `OLLAMA_HOST`；在那台電腦上 `curl http://localhost:11434/api/tags` 應有回應 |
| Ollama 403 | `OLLAMA_ORIGINS` 沒包含 App 網址，或設定後沒有完全重啟 Ollama |
| Ollama「瀏覽器不允許呼叫 http 網址」 | https 網站不能連 http 的區網網址 → 改用 Tailscale 的 https 網址（見 iPad 用 Ollama） |
| Mac Safari 連不到 localhost 的 Ollama | Safari 擋 https→http；改用 Chrome／Edge，或用 Tailscale 網址 |
| Ollama「尚未安裝 qwen2.5:7b」 | 在那台電腦執行 `ollama pull qwen2.5:7b`，或把模型名稱改成已安裝的模型 |
| 文獻搜尋失敗 | PubMed／Europe PMC 暫時忙碌，稍後再試；常用的話填 NCBI API key（6.2） |
| OpenAlex 篇數很少或被略過 | 沒有 key 時整個網路共用的每日額度用完了；填 OpenAlex API key（6.1） |
| EPO「需要免費金鑰」 | 設定 → 文獻資料庫還沒填 EPO Consumer Key／Secret（6.3） |
| EPO「金鑰不正確」 | Consumer Key 與 Secret 貼反或有空白；回 developers.epo.org → My Apps 重新複製 |
| Grabit「連不到 Grabit」 | 網址打錯（要含 `https://`、只填到網域），或 Grabit 沒有開著 |
| Grabit「金鑰無效」 | 金鑰被撤銷或貼錯；到 Grabit 個人設定重新產生一把 |
| 匯入 Grabit 的 PDF 沒有文字 | 掃描成圖片的 PDF 需要先做 OCR；有密碼的 PDF 要先解除 |

---

## 本機開發

```bash
npm install
npm run dev                      # App：http://localhost:5173（同步請在設定填雲端 App 網址）
npm test
# 在本機跑 Worker＋D1（需要 Node 22）
npx wrangler@4.160.0 d1 migrations apply researchcanvas --local
echo 'SYNC_TOKENS="dev:devkey"' > .dev.vars
npm run build && npx wrangler@4.160.0 dev   # http://localhost:8787
npm run build:docs                         # 說明書 → docs-site/dist
```
