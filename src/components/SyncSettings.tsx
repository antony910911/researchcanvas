import { useState } from 'react';
import { serverStatus } from '../sync/engine';
import { runSync, syncSettingsChanged, useSyncState } from '../sync/auto';
import { generateSyncKey, getSyncSettings, setSyncSettings, type SyncSettings as S } from '../sync/settings';

const DOCS = 'https://github.com/antony910911/researchcanvas/blob/main/docs/SETUP.md#3-開啟跨裝置同步';

export default function SyncSettings() {
  const [s, setS] = useState<S>(getSyncSettings());
  const [showKey, setShowKey] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; msg: string } | 'testing' | null>(null);
  const state = useSyncState();

  const save = (patch: Partial<S>) => {
    const next = { ...s, ...patch };
    setS(next);
    setSyncSettings(next);
    syncSettingsChanged();
  };

  const check = async () => {
    setTest('testing');
    try {
      const r = await serverStatus({ ...s, enabled: true });
      setTest({ ok: true, msg: `連線成功（${r.user}，雲端 ${r.records} 筆資料）` });
    } catch (e) {
      setTest({ ok: false, msg: (e as Error).message });
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(s.token);
      setTest({ ok: true, msg: '已複製金鑰' });
    } catch {
      setShowKey(true);
    }
  };

  const box = { border: '1px solid var(--border)', borderRadius: 8, padding: 10 } as const;

  return (
    <div style={box} className="stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <label className="row" style={{ gap: 8, fontWeight: 600 }}>
          <input type="checkbox" checked={s.enabled} disabled={!s.token} onChange={(e) => save({ enabled: e.target.checked })} />
          開啟跨裝置同步（Cloudflare）
        </label>
        <span className="row" style={{ gap: 6 }}>
          {test === 'testing' && <span className="badge">測試中…</span>}
          {test && test !== 'testing' && <span className={'badge ' + (test.ok ? 'ok' : 'bad')} style={{ whiteSpace: 'normal' }}>{test.msg}</span>}
          <button className="btn small" onClick={check} disabled={!s.token}>連線測試</button>
          <button className="btn small" onClick={runSync} disabled={!s.enabled || !s.token || state.kind === 'syncing'}>立即同步</button>
        </span>
      </div>
      <div className="grid2">
        <label className="field"><span>同步金鑰</span>
          <span className="row" style={{ gap: 4 }}>
            <input
              type={showKey ? 'text' : 'password'}
              value={s.token}
              onChange={(e) => save({ token: e.target.value.trim(), enabled: s.enabled && !!e.target.value.trim() })}
              placeholder="貼上金鑰，或按「產生」"
              autoComplete="off"
              spellCheck={false}
            />
            <button className="btn ghost small" onClick={() => setShowKey((v) => !v)}>{showKey ? '隱藏' : '顯示'}</button>
          </span>
        </label>
        <label className="field"><span>同步伺服器網址（留白＝本網站）</span>
          <input type="text" value={s.url} onChange={(e) => save({ url: e.target.value.trim() })} placeholder="https://researchcanvas.xxx.workers.dev" autoComplete="off" />
        </label>
      </div>
      <label className="row small" style={{ gap: 8 }}>
        <input type="checkbox" checked={s.prefs !== false} onChange={(e) => save({ prefs: e.target.checked })} />
        一併同步 API 金鑰與設定（Gemini、Ollama、NCBI、Grabit、目前使用的 AI），換裝置只要貼同步金鑰
      </label>
      <div className="row" style={{ gap: 6 }}>
        <button className="btn small" onClick={() => { save({ token: generateSyncKey(), enabled: false }); setShowKey(true); setTest(null); }}>
          產生新金鑰（第一台裝置）
        </button>
        <button className="btn small ghost" onClick={copy} disabled={!s.token}>複製金鑰</button>
        {state.kind === 'error' && <span className="small" style={{ color: 'var(--bad)' }}>上次同步失敗：{state.message}</span>}
      </div>
      <div className="howto">
        研究資料平常存在這台裝置，連上網路時自動與你的 Cloudflare 同步；離線照常使用，恢復連線後自動補上。
        兩台裝置改到同一張便利貼時，以最後修改的為準。
        <ol>
          <li>第一台裝置按「產生新金鑰」→「複製金鑰」</li>
          <li>到 Cloudflare 把金鑰存成祕密變數 <code>SYNC_TOKENS</code>（<a href={DOCS} target="_blank" rel="noreferrer">步驟</a>）</li>
          <li>回來按「連線測試」，成功後勾選「開啟跨裝置同步」</li>
          <li>其他裝置：貼上同一把金鑰 → 連線測試 → 勾選開啟</li>
        </ol>
        金鑰等同密碼，拿到的人可以讀寫你的研究資料；請用 AirDrop 或密碼管理工具傳到其他裝置，不要貼在公開的地方。
        勾選「一併同步 API 金鑰與設定」時，金鑰會存在你自己的 Cloudflare D1（只有拿得到同步金鑰的人讀得到），其他裝置同步後自動帶入；外觀與字型仍是每台裝置各自設定。
      </div>
    </div>
  );
}
