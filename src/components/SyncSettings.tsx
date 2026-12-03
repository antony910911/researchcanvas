import { useState } from 'react';
import { claimSync, serverStatus, syncHealth } from '../sync/engine';
import { runSync, syncSettingsChanged, useSyncState } from '../sync/auto';
import { syncLink } from '../sync/link';
import { generateSyncKey, getSyncSettings, setSyncSettings, type SyncSettings as S } from '../sync/settings';

const DOCS = 'https://github.com/antony910911/researchcanvas/blob/main/docs/SETUP.md#3-開啟跨裝置同步';

type Msg = { ok: boolean; msg: string } | 'busy' | null;

export default function SyncSettings() {
  const [s, setS] = useState<S>(getSyncSettings());
  const [showKey, setShowKey] = useState(false);
  const [test, setTest] = useState<Msg>(null);
  const [linkShown, setLinkShown] = useState<string | null>(null);
  const state = useSyncState();

  const save = (patch: Partial<S>) => {
    const next = { ...s, ...patch };
    setS(next);
    setSyncSettings(next);
    syncSettingsChanged();
  };

  const check = async () => {
    setTest('busy');
    try {
      const r = await serverStatus({ ...s, enabled: true });
      setTest({ ok: true, msg: `連線成功（${r.user}，雲端 ${r.records} 筆資料）` });
    } catch (e) {
      setTest({ ok: false, msg: (e as Error).message });
    }
  };

  /** 一鍵開啟：網站還沒有金鑰時，產生一把並登記；已經有時，說明要從第一台裝置拿連結 */
  const turnOn = async () => {
    setTest('busy');
    try {
      if (s.token) {
        await serverStatus({ ...s, enabled: true });
        save({ enabled: true });
        setTest({ ok: true, msg: '已開啟同步' });
        return;
      }
      const h = await syncHealth(s);
      if (!h.claimable) {
        setTest({ ok: false, msg: '這個網站已經在別台裝置開過同步：請到那台裝置的設定按「複製連結給其他裝置」，再在這台打開那個連結' });
        return;
      }
      const token = generateSyncKey();
      await claimSync({ ...s, token });
      save({ token, enabled: true, prefs: s.prefs ?? true });
      setTest({ ok: true, msg: '已開啟同步。其他裝置請用下面的「複製連結給其他裝置」' });
    } catch (e) {
      setTest({ ok: false, msg: (e as Error).message });
    }
  };

  const copyLink = async () => {
    const link = syncLink(s.token);
    try {
      await navigator.clipboard.writeText(link);
      setTest({ ok: true, msg: '已複製連結，請用 AirDrop、LINE 傳給自己，在另一台裝置打開' });
    } catch {
      setLinkShown(link);
    }
  };

  const copyKey = async () => {
    try {
      await navigator.clipboard.writeText(s.token);
      setTest({ ok: true, msg: '已複製金鑰' });
    } catch {
      setShowKey(true);
    }
  };

  const box = { border: '1px solid var(--border)', borderRadius: 8, padding: 10 } as const;
  const on = s.enabled && !!s.token;

  return (
    <div style={box} className="stack">
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
        <strong>{on ? '☁ 跨裝置同步：已開啟' : '☁ 跨裝置同步：未開啟（資料只存在這台裝置）'}</strong>
        <span className="row" style={{ gap: 6 }}>
          {!on && <button className="btn small primary" onClick={turnOn} disabled={test === 'busy'}>在這台裝置開啟同步</button>}
          {on && <button className="btn small primary" onClick={copyLink}>複製連結給其他裝置</button>}
          {on && <button className="btn small" onClick={runSync} disabled={state.kind === 'syncing'}>立即同步</button>}
        </span>
      </div>
      {test === 'busy' && <span className="badge">處理中…</span>}
      {test && test !== 'busy' && <div className={'small'} style={{ color: test.ok ? 'var(--ok)' : 'var(--bad)' }}>{test.msg}</div>}
      {state.kind === 'error' && on && <div className="small" style={{ color: 'var(--bad)' }}>上次同步失敗：{state.message}</div>}
      {state.kind === 'idle' && state.skipped && on && (
        <div className="small" style={{ color: 'var(--warn)' }} title={state.skipped.join('\n')}>
          有 {state.skipped.length} 筆資料太大，沒辦法同步（{state.skipped.slice(0, 2).join('、')}{state.skipped.length > 2 ? '…' : ''}），其他資料都已同步
        </div>
      )}
      {linkShown && (
        <label className="field"><span>複製這個連結（不能自動複製時）</span>
          <input type="text" readOnly value={linkShown} onFocus={(e) => e.currentTarget.select()} />
        </label>
      )}
      <div className="howto">
        <ol style={{ margin: '4px 0' }}>
          <li>第一台裝置：按「在這台裝置開啟同步」。</li>
          <li>按「複製連結給其他裝置」，用 AirDrop、LINE 傳給自己。</li>
          <li>在另一台裝置打開那個連結，就會自動開啟同步並下載所有專案、文獻、白板與設定（API 金鑰預設不同步，要在每台裝置各填一次）。</li>
        </ol>
        之後兩台都會自動同步（開啟時、每分鐘、修改後幾秒），離線照常使用。兩台改到同一張便利貼時，以最後修改的為準。
        連結裡的金鑰等同密碼，拿到的人可以讀寫你的研究資料，不要貼在公開的地方。
      </div>
      <label className="row small" style={{ gap: 8 }}>
        <input type="checkbox" checked={s.prefs !== false} onChange={(e) => save({ prefs: e.target.checked })} />
        一併同步設定（AI 模型、Ollama、資料庫、Grabit 網址、目前使用的 AI）
      </label>
      <label className="row small" style={{ gap: 8 }} title="金鑰會以明文存在你的 Cloudflare D1。不勾的話，每台裝置要各自填一次金鑰">
        <input type="checkbox" checked={s.secrets === true} disabled={s.prefs === false} onChange={(e) => save({ secrets: e.target.checked })} />
        連 API 金鑰也同步（Gemini、NCBI、OpenAlex、EPO、Grabit；雲端存的是明文，預設不同步）
      </label>
      <details>
        <summary className="small">進階：手動貼金鑰、自訂伺服器</summary>
        <div className="stack" style={{ marginTop: 8 }}>
          <label className="row small" style={{ gap: 8 }}>
            <input type="checkbox" checked={s.enabled} disabled={!s.token} onChange={(e) => save({ enabled: e.target.checked })} />
            開啟同步
          </label>
          <div className="grid2">
            <label className="field"><span>同步金鑰</span>
              <span className="row" style={{ gap: 4 }}>
                <input
                  type={showKey ? 'text' : 'password'}
                  value={s.token}
                  onChange={(e) => save({ token: e.target.value.trim(), enabled: s.enabled && !!e.target.value.trim() })}
                  placeholder="貼上金鑰"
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
          <div className="row" style={{ gap: 6 }}>
            <button className="btn small" onClick={check} disabled={!s.token}>連線測試</button>
            <button className="btn small ghost" onClick={copyKey} disabled={!s.token}>複製金鑰</button>
            <button className="btn small ghost" onClick={() => { save({ token: generateSyncKey(), enabled: false }); setShowKey(true); setTest(null); }}>產生新金鑰</button>
          </div>
          <div className="small muted">
            也可以照舊把金鑰存成 Cloudflare 祕密變數 <code>SYNC_TOKENS</code>（<a href={DOCS} target="_blank" rel="noreferrer">步驟</a>），設了之後以它為準。
          </div>
        </div>
      </details>
    </div>
  );
}
