# 架設說明

本工具是純靜態網站（PWA），**不需要伺服器、資料庫或付費服務**。
部署一次後，iPad、Mac、Windows 都用同一個網址開啟。

- 正式網址（部署後）：**https://antony910911.github.io/researchcanvas/**
- 使用說明：[GUIDE.md](GUIDE.md)

目錄

1. [部署到 GitHub Pages（一次性）](#1-部署到-github-pages一次性)
2. [安裝到 iPad／Mac／Windows](#2-安裝到-ipadmacwindows)
3. [設定 AI：Gemini 免費金鑰](#3-設定-aigemini-免費金鑰)
4. [設定 AI：Ollama（Mac／Windows 本機）](#4-設定-aiollamamacwindows-本機)
5. [iPad 用 Ollama](#ipad-用-ollama)
6. [資料與備份](#6-資料與備份)
7. [疑難排解](#7-疑難排解)
8. [其他部署方式](#8-其他部署方式)

---

## 1. 部署到 GitHub Pages（一次性）

repo 已附自動部署設定（`.github/workflows/deploy.yml`）：每次合併到 `main`，GitHub 會自動跑測試、建置並更新網站。
公開 repo 使用 GitHub Pages 免費。

**你只需要做一次：**

1. 打開 repo 的 **Settings → Pages**：<https://github.com/antony910911/researchcanvas/settings/pages>
2. 在 **Build and deployment → Source** 選 **GitHub Actions**（不用按儲存，選了就生效）。
3. 到 **Actions** 分頁 → 左側選 **Deploy to GitHub Pages** → 右上 **Run workflow** → **Run workflow**。
   （之後每次合併 PR 都會自動部署，不用再手動按。）
4. 約 1–2 分鐘後，綠色勾勾出現，打開 <https://antony910911.github.io/researchcanvas/>。

> 如果第 3 步之前已經有一次失敗的部署（因為 Pages 還沒開），重新 Run workflow 即可。

---

## 2. 安裝到 iPad／Mac／Windows

開啟網址後「加入主畫面／安裝」，就會像 App 一樣全螢幕開啟，也能離線打開（文獻搜尋與 AI 仍需網路）。

| 裝置 | 步驟 |
|---|---|
| iPad／iPhone | 用 **Safari** 開網址 → 分享按鈕 → **加入主畫面** |
| Mac（Safari 17+） | 選單 **檔案 → 加入 Dock** |
| Mac／Windows（Chrome／Edge） | 網址列右側的 **安裝** 圖示（或選單 → 安裝 Research Canvas） |

更新：網站更新後，重新開啟 App 會自動載入新版（必要時關掉再開一次）。

---

## 3. 設定 AI：Gemini 免費金鑰

最簡單、iPad 也能用。每台裝置都要各自設定一次（金鑰只存在該裝置）。

1. 用 Google 帳號登入 [Google AI Studio → API keys](https://aistudio.google.com/apikey)，按 **Create API key**。不需要信用卡。
2. 複製以 `AIza` 開頭的金鑰。
3. 開啟本工具 → 右上 **設定** → Gemini 區塊貼上金鑰 → **連線測試**。
   成功後會自動列出可用模型，並選好建議的 Flash 模型。
4. 點選 **Google Gemini（免費層）** 的圓鈕。頂列會顯示「AI: Gemini」。

免費層須知

- 有每分鐘與每日次數上限（Flash 約每分鐘 10 次）。設定頁的「每分鐘最多呼叫次數」預設 8，超過上限時會自動等待重試。
- Google 可能使用免費層的輸入內容改進產品（可能有人工審閱）。**未發表數據、病人資料等機密內容請用 Ollama。**
- 金鑰只存在該裝置的瀏覽器，直接送到 Google；請勿在共用電腦上儲存。
- 若金鑰外流，到 AI Studio 刪除該金鑰再建立新的即可。

---

## 4. 設定 AI：Ollama（Mac／Windows 本機）

模型跑在你自己的電腦上，完全免費、資料不出電腦。建議 16 GB 記憶體以上。

### 4.1 安裝與下載模型

1. 到 <https://ollama.com/download> 下載安裝並開啟 Ollama。
2. 打開終端機（Mac：「終端機」；Windows：「PowerShell」），下載模型：

   ```bash
   ollama pull qwen2.5:7b
   ```

   `qwen2.5:7b` 中英文都不錯、約 5 GB。電腦較弱可改 `qwen2.5:3b`，較強可用 `qwen2.5:14b`；在設定頁「模型名稱」填同樣的名字。

### 4.2 允許本網站呼叫 Ollama

Ollama 預設只接受本機網頁的呼叫，要把本網站的網址加入允許清單（**只填到網域，不含路徑**）：

**Mac**（終端機）：

```bash
launchctl setenv OLLAMA_ORIGINS "https://antony910911.github.io"
```

**Windows**（PowerShell）：

```powershell
setx OLLAMA_ORIGINS "https://antony910911.github.io"
```

設定後**完全結束 Ollama 再重新開啟**（Mac：選單列的 Ollama 圖示 → Quit；Windows：右下角系統匣圖示 → Quit）。

> 也在本機用 `npm run dev` 開發的話，可以用逗號加上：`"https://antony910911.github.io,http://localhost:5173"`。
> Mac 的 `launchctl setenv` 重開機後會失效，重開機後需再執行一次（或改用下方 4.4 的永久設定）。

### 4.3 在本工具中設定

設定 → Ollama 區塊：網址 `http://localhost:11434`、模型 `qwen2.5:7b` → **連線測試** → 點選 Ollama 的圓鈕。

**Mac 請用 Chrome 或 Edge 開本工具。** 網站是 https，Safari 會擋下對 `http://localhost` 的呼叫（Chrome／Edge／Firefox 允許）。
Chrome 第一次可能詢問「允許存取區域網路上的裝置」，請按允許。
一定要用 Safari 的話，照下一節設定 Tailscale，改用 https 網址。

### 4.4 Mac 永久設定（選用）

建立開機時自動設定環境變數的 LaunchAgent：

```bash
cat > ~/Library/LaunchAgents/ollama.env.plist <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>ollama.env</string>
  <key>ProgramArguments</key><array>
    <string>/bin/sh</string><string>-c</string>
    <string>launchctl setenv OLLAMA_ORIGINS "https://antony910911.github.io"; launchctl setenv OLLAMA_HOST "0.0.0.0:11434"</string>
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

1. 完成上面第 4 節（安裝 Ollama、下載模型、設定 `OLLAMA_ORIGINS`）。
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
> 兩者都是 http 就不會被擋，但只能在同一個 Wi-Fi 使用、無法離線安裝，而且資料與正式網址分開存放（見第 6 節）。

### 安全提醒

- `OLLAMA_HOST=0.0.0.0` 會讓同一網路的其他裝置也能使用你的 Ollama。只在家裡或可信任的網路這樣設定；在公共 Wi-Fi 上請關閉 Ollama 或改回預設。
- Tailscale Serve 的網址只有你 Tailscale 網路內的裝置連得到，不會公開到網際網路（不要用 `tailscale funnel`，那會公開）。

---

## 6. 資料與備份

- 研究資料存在**每個裝置、每個網址各自的瀏覽器資料庫**（IndexedDB）。iPad 與 Mac 的資料**不會自動同步**（跨裝置同步規劃在 M3）。
  `https://antony910911.github.io/researchcanvas/` 與 `http://localhost:5173` 也算兩個不同的地方。
- 要搬資料：在 A 裝置按 **匯出 JSON** → 用 AirDrop／iCloud Drive 傳到 B 裝置 → B 裝置按 **匯入**。
- 請定期匯出 JSON 備份。iPad 上「加入主畫面」的 App 資料較不會被系統清除，但刪除該 App 圖示或清除 Safari 網站資料會一起刪掉。
- AI 設定（金鑰、模型）與 NCBI 設定也是每台裝置各自設定，**不會**被匯出。

---

## 7. 疑難排解

| 狀況 | 原因與解法 |
|---|---|
| 網址打開是 404 | Pages 尚未啟用或部署未完成：照第 1 節操作，看 Actions 是否為綠勾 |
| 開啟後還是舊版 | 關掉 App（或分頁）再開一次；仍舊版就在 Safari 設定中清除該網站資料（記得先匯出 JSON） |
| Gemini「金鑰無效」 | 重新從 AI Studio 複製，確認開頭是 `AIza`、前後沒有空白 |
| Gemini「免費額度已達上限」 | 等一分鐘（每分鐘上限）或明天（每日上限）；可在設定降低每分鐘呼叫次數，或改用 Flash-Lite |
| Gemini「找不到此模型」 | 按連線測試，會自動改選目前可用的模型 |
| Ollama「無法連線」 | Ollama 沒開、網址打錯、或（另一台電腦）沒設定 `OLLAMA_HOST`；在那台電腦上 `curl http://localhost:11434/api/tags` 應有回應 |
| Ollama 403 | `OLLAMA_ORIGINS` 沒包含 `https://antony910911.github.io`，或設定後沒有完全重啟 Ollama |
| Ollama「瀏覽器不允許呼叫 http 網址」 | https 網站不能連 http 的區網網址 → 改用 Tailscale 的 https 網址（見 iPad 用 Ollama） |
| Mac Safari 連不到 localhost | Safari 擋 https→http；改用 Chrome／Edge，或用 Tailscale 網址 |
| Ollama「尚未安裝 qwen2.5:7b」 | 在那台電腦執行 `ollama pull qwen2.5:7b`，或把設定頁的模型名稱改成已安裝的模型 |
| Ollama 很慢或逾時 | 模型太大：改用 `qwen2.5:3b`；第一次呼叫要載入模型，會比較久 |
| 文獻搜尋失敗 | PubMed／Europe PMC 暫時忙碌，稍後再試；常用的話到設定填 NCBI API key |

---

## 8. 其他部署方式

- **Cloudflare Pages**（免費，repo 改為私人時可用）：Cloudflare 後台 → Workers & Pages → Create → Pages → 連結 GitHub repo；
  Build command `npm run build`、Output directory `dist`、環境變數 `NODE_VERSION=20`。
  網址會是 `https://<專案名>.pages.dev`，`OLLAMA_ORIGINS` 要改成這個網址。
- **只在自己電腦用**：`npm install && npm run dev`，開 <http://localhost:5173>。
