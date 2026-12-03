import { useState } from 'react';
import { listGeminiModels, rankGeminiModels } from '../ai/gemini';
import { mixedContentProblem } from '../ai/ollama';
import { getActiveProvider, PROVIDERS, setActiveProvider } from '../ai/registry';
import { getAISettings, setAISettings, type AISettings } from '../ai/settings';
import type { HealthStatus, ProviderId } from '../ai/types';
import { getSourceSettings, setSourceSettings } from '../sources/settings';
import GrabitSettingsPanel from './GrabitSettings';
import LookSettings from './LookSettings';
import SyncSettings from './SyncSettings';
import { Dialog } from './ui';

const GEMINI_MODELS = [
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash（建議）' },
  { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite（較快、額度較多）' },
  { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro（較強，免費額度很少）' },
];

/** 偏好穩定版 Flash（非 lite / preview / exp），版本號最大者 */
export function pickDefaultGemini(list: { id: string }[]): string {
  return rankGeminiModels(list)[0].id;
}

const GUIDE_URL = 'https://github.com/antony910911/researchcanvas/blob/main/docs/SETUP.md';

const ORIGIN = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173';

export default function SettingsDialog({ onClose }: { onClose: () => void }) {
  const [active, setActive] = useState<ProviderId>(getActiveProvider().id);
  const [health, setHealth] = useState<Record<string, HealthStatus | 'testing'>>({});
  const [ai, setAi] = useState<AISettings>(getAISettings());
  const [models, setModels] = useState(GEMINI_MODELS);
  const [showKey, setShowKey] = useState(false);
  const [src, setSrc] = useState(getSourceSettings());

  const saveSrc = (patch: Partial<typeof src>) => {
    const next = { ...src, ...patch };
    setSrc(next);
    setSourceSettings(next);
  };
  const saveAi = (next: AISettings) => {
    setAi(next);
    setAISettings(next);
  };
  const mixed = mixedContentProblem(ai.ollama.baseUrl, typeof location !== 'undefined' ? location.protocol : 'http:');
  const gemini = (patch: Partial<AISettings['gemini']>) => saveAi({ ...ai, gemini: { ...ai.gemini, ...patch } });
  const ollama = (patch: Partial<AISettings['ollama']>) => saveAi({ ...ai, ollama: { ...ai.ollama, ...patch } });

  const choose = (id: ProviderId) => {
    setActive(id);
    setActiveProvider(id);
  };

  const test = async (id: ProviderId) => {
    const p = PROVIDERS.find((x) => x.id === id)!;
    setHealth((h) => ({ ...h, [id]: 'testing' }));
    if (id === 'gemini') {
      // 先列出此金鑰可用的模型；目前選的模型已下架時，自動改選最新的 Flash
      try {
        const list = await listGeminiModels(ai.gemini.apiKey);
        if (list.length) {
          setModels(list);
          if (!list.some((m) => m.id === ai.gemini.model)) {
            const pick = pickDefaultGemini(list);
            gemini({ model: pick }); // 已寫入本機設定，healthCheck 會讀到新模型
          }
        }
      } catch {
        /* 交給 healthCheck 顯示錯誤 */
      }
    }
    const r = await p.healthCheck();
    setAi(getAISettings()); // 連線測試可能自動改選了可用的模型
    setHealth((h) => ({ ...h, [id]: r }));
  };

  const Health = ({ id }: { id: ProviderId }) => {
    const h = health[id];
    if (!h) return null;
    if (h === 'testing') return <span className="badge">測試中…</span>;
    return <span className={'badge ' + (h.ok ? 'ok' : 'bad')} style={{ whiteSpace: 'normal' }}>{h.message}</span>;
  };

  const Radio = ({ id, children }: { id: ProviderId; children: React.ReactNode }) => (
    <label className="row" style={{ gap: 8, fontWeight: 600 }}>
      <input type="radio" name="provider" checked={active === id} onChange={() => choose(id)} />
      {children}
    </label>
  );

  const box = { border: '1px solid var(--border)', borderRadius: 8, padding: 10 } as const;

  return (
    <Dialog title="設定" onClose={onClose} footer={<><span className="small muted" style={{ marginRight: 'auto' }} title="畫面跟說明不一樣時，請重新整理或把 App 關掉重開">版本 {__BUILD__}</span><button className="btn primary" onClick={onClose}>完成</button></>}>
      <div className="stack">
        <h3 style={{ fontSize: 13, margin: '0 0 6px' }}>外觀</h3>
        <LookSettings />

        <h3 style={{ fontSize: 13, margin: '18px 0 4px' }}>AI 模型（皆免費）</h3>
        <div className="small muted">
          AI 負責拆關鍵字、歸納目的、在文獻池內回答，以及判斷原文是否支持 ChatGPT 的主張。
          不論用哪個模型，引文都必須逐字存在於原文（證據閘門），文獻資訊一律取自資料庫。
        </div>
        <label className="row small" style={{ gap: 8, margin: '6px 0' }} title="引文存在不代表它支持結論：回答後再請 AI 逐一判斷每個結論是否被引用的原文支持（數值、條件、因果、統計顯著性）">
          <input type="checkbox" checked={ai.checkSupport !== false} onChange={(e) => saveAi({ ...ai, checkSupport: e.target.checked })} />
          回答後檢查「原文是否真的支持結論」（每次回答多 1 次 AI 呼叫）
        </label>

        {/* Gemini */}
        <div style={box} className="stack">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <Radio id="gemini">Google Gemini（免費層）<span className="badge">iPad／Mac／Windows</span></Radio>
            <span className="row" style={{ gap: 6 }}>
              <Health id="gemini" />
              <button className="btn small" onClick={() => test('gemini')} disabled={!ai.gemini.apiKey}>連線測試</button>
            </span>
          </div>
          <div className="grid2">
            <label className="field"><span>API 金鑰</span>
              <span className="row" style={{ gap: 4 }}>
                <input
                  type={showKey ? 'text' : 'password'}
                  value={ai.gemini.apiKey}
                  onChange={(e) => gemini({ apiKey: e.target.value.trim() })}
                  placeholder="AIza…"
                  autoComplete="off"
                  spellCheck={false}
                />
                <button className="btn ghost small" onClick={() => setShowKey((v) => !v)}>{showKey ? '隱藏' : '顯示'}</button>
              </span>
            </label>
            <label className="field"><span>模型</span>
              <select value={ai.gemini.model} onChange={(e) => gemini({ model: e.target.value })}>
                {!models.some((m) => m.id === ai.gemini.model) && <option value={ai.gemini.model}>{ai.gemini.model}</option>}
                {models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            </label>
            <label className="field"><span>每分鐘最多呼叫次數</span>
              <input type="number" min={1} max={60} value={ai.gemini.rpm} onChange={(e) => gemini({ rpm: Math.max(1, Number(e.target.value) || 1) })} />
            </label>
          </div>
          <label className="row small" style={{ gap: 8, marginTop: 6 }} title="把段落轉成語意向量，找出用字不同但意思相近的證據。每段只算一次並存在這台裝置；額度和回答問題分開計算">
            <input type="checkbox" checked={ai.gemini.semantic !== false} onChange={(e) => gemini({ semantic: e.target.checked })} />
            回答問題時也用語意檢索（Gemini embedding，免費；找不到相同字詞也能找到意思相近的段落）
          </label>
          <div className="howto">
            <strong>如何取得免費金鑰（約 1 分鐘）</strong>
            <ol>
              <li>用 Google 帳號登入 <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">Google AI Studio → Get API key</a></li>
              <li>按「Create API key」，複製以 <code>AIza</code> 開頭的金鑰，貼到上方</li>
              <li>按「連線測試」，成功後選取 Gemini</li>
            </ol>
            <strong>免費層的限制</strong>
            <ul style={{ margin: '4px 0', paddingLeft: 18 }}>
              <li>有每分鐘與每日次數上限（依模型而異，Flash 約每分鐘 10 次）。每分鐘超過時會自動等待重試；某個模型當天額度用完時，會暫時改用其他 Gemini 模型（各模型額度分開算），全部用完才請你轉交給 AI 助手，不會改用 Mock。</li>
              <li>匯入 ChatGPT 對話時，每句主張約用 2 次呼叫；長對話可能要等幾分鐘或分天進行。</li>
              <li><strong>隱私：</strong>Google 可能用免費層的輸入內容改進產品（含人工審閱）。未發表的資料、病人資料等機密內容請改用 Ollama。</li>
              <li>金鑰只存在這台裝置的瀏覽器，直接送到 Google，不經過任何其他伺服器。請勿在共用電腦上儲存。</li>
            </ul>
          </div>
        </div>

        {/* Ollama */}
        <div style={box} className="stack">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <Radio id="ollama">Ollama（自己的電腦執行）<span className="badge">Mac／Windows；iPad 可連到電腦</span></Radio>
            <span className="row" style={{ gap: 6 }}>
              <Health id="ollama" />
              <button className="btn small" onClick={() => test('ollama')}>連線測試</button>
            </span>
          </div>
          <div className="grid2">
            <label className="field"><span>Ollama 網址</span>
              <input type="text" value={ai.ollama.baseUrl} onChange={(e) => ollama({ baseUrl: e.target.value.trim() })} autoComplete="off" />
            </label>
            <label className="field"><span>模型名稱</span>
              <input type="text" value={ai.ollama.model} onChange={(e) => ollama({ model: e.target.value.trim() })} autoComplete="off" />
            </label>
          </div>
          <div className="howto">
            完全免費、資料不離開你的電腦，但需要電腦夠力（建議 16 GB 記憶體以上），速度比雲端慢。
            iPad 本身跑不動 Ollama，但可以連到家裡或辦公室開著的 Mac／PC：網址填那台電腦的 Tailscale https 網址
            （<a href={GUIDE_URL + '#ipad-用-ollama'} target="_blank" rel="noreferrer">步驟見架設說明</a>）。
            <ol>
              <li>到 <a href="https://ollama.com/download" target="_blank" rel="noreferrer">ollama.com</a> 下載安裝</li>
              <li>終端機執行 <code>ollama pull {ai.ollama.model || 'qwen2.5:7b'}</code>（qwen2.5 中英文都不錯）</li>
              <li>允許本網站呼叫 Ollama，再重新啟動 Ollama：
                <br />Mac：<code>launchctl setenv OLLAMA_ORIGINS "{ORIGIN}"</code>
                <br />Windows：<code>setx OLLAMA_ORIGINS "{ORIGIN}"</code>
              </li>
              <li>要讓 iPad 或其他裝置連進來，再加設 <code>OLLAMA_HOST</code> 為 <code>0.0.0.0:11434</code>（方法同上），並依架設說明開 Tailscale Serve</li>
            </ol>
            本網站是 https 時，Safari 會擋下對 http 網址（含 http://localhost）的呼叫；Mac 上請改用 Chrome／Edge，或使用 Tailscale 的 https 網址。
            {mixed && <div style={{ color: mixed.blocked ? 'var(--bad)' : 'var(--warn)', marginTop: 4 }}>⚠ {mixed.message}</div>}
          </div>
        </div>

        {/* 轉交給 AI 助手 */}
        <div style={box}>
          <Radio id="handoff">轉交給 AI 助手（ChatGPT／Claude 等）<span className="badge">不需要金鑰</span></Radio>
          <div className="small muted" style={{ marginTop: 4 }}>
            每次要用 AI 時，App 會整理好提示讓你一鍵複製，貼到你已經在用的 AI 助手，再把它的回覆貼回來。
            不吃 Gemini 額度，但每一步都要手動複製貼上（回答問題時若有勾「檢查原文是否真的支持結論」，每題是兩步）。
            貼回來的內容一樣要通過證據閘門與來源檢查。
            <br />選 Gemini 時，如果今天所有 Gemini 模型的免費額度都用完，也會自動跳出轉交視窗，不用來這裡切換。
          </div>
        </div>

        {/* Mock 與日後付費 */}
        <div style={box}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <Radio id="mock">Mock（規則模擬，離線）<span className="badge mock">MOCK</span></Radio>
          </div>
          <div className="small muted" style={{ marginTop: 4 }}>
            不呼叫任何模型，結果會標示 MOCK。Claude 與 OpenAI GPT 為付費服務，介面已預留，日後需要時再加入。
          </div>
        </div>

        <h3 style={{ fontSize: 13, margin: '18px 0 6px' }}>跨裝置同步</h3>
        <SyncSettings />

        <h3 style={{ fontSize: 13, margin: '18px 0 6px' }}>文獻資料庫</h3>
        <div className="small muted">
          PubMed、Europe PMC、OpenAlex 都免費。NCBI API key（免費申請）可把 PubMed 速率上限從每秒 3 次提高到 10 次；email 選填，只會送給 NCBI。
          OpenAlex 沒有 key 時，同一個網路（例如學校、公司）的所有人每天共用約 100 次檢索；免費註冊 openalex.org 後到帳號設定複製 API key 貼上，就有自己獨立、多很多的額度。
        </div>
        <div className="grid2" style={{ marginTop: 8 }}>
          <label className="field"><span>NCBI API key（選填）</span>
            <input type="text" value={src.ncbiApiKey} onChange={(e) => saveSrc({ ncbiApiKey: e.target.value.trim() })} autoComplete="off" />
          </label>
          <label className="field"><span>聯絡 email（選填）</span>
            <input type="text" value={src.ncbiEmail} onChange={(e) => saveSrc({ ncbiEmail: e.target.value.trim() })} autoComplete="off" />
          </label>
          <label className="field"><span>OpenAlex API key（建議填）</span>
            <input type="text" value={src.openAlexApiKey} onChange={(e) => saveSrc({ openAlexApiKey: e.target.value.trim() })} autoComplete="off" />
          </label>
        </div>
        <div className="small muted" style={{ marginTop: 10 }}>
          專利：EPO（歐洲專利局）的 Open Patent Services 免費，收錄美國、中國、日本、台灣、歐洲、WIPO 等全球專利，每週 4 GB 流量。
          到 <a href="https://developers.epo.org/" target="_blank" rel="noreferrer">developers.epo.org</a> 免費註冊 → My Apps 新增一個 App → 複製 Consumer Key 與 Consumer Secret 貼在下面。
          之後在搜尋的「資料庫」選「EPO 專利」就能找專利；EP、WO 專利還能抓請求項當證據。
        </div>
        <div className="grid2" style={{ marginTop: 8 }}>
          <label className="field"><span>EPO Consumer Key</span>
            <input type="text" value={src.epoKey} onChange={(e) => saveSrc({ epoKey: e.target.value.trim() })} autoComplete="off" />
          </label>
          <label className="field"><span>EPO Consumer Secret</span>
            <input type="password" value={src.epoSecret} onChange={(e) => saveSrc({ epoSecret: e.target.value.trim() })} autoComplete="off" />
          </label>
        </div>

        <h3 style={{ fontSize: 13, margin: '18px 0 6px' }}>Grabit（檔案庫）</h3>
        <GrabitSettingsPanel />

        <div className="small muted" style={{ marginTop: 12 }}>
          資料儲存：存在此瀏覽器的 IndexedDB（本機）；開啟跨裝置同步後會同時存到你的 Cloudflare。仍建議定期「匯出 JSON」備份。
        </div>
      </div>
    </Dialog>
  );
}
