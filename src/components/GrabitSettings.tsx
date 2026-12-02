import { useEffect, useState } from 'react';
import { getGrabitSettings, grabitMe, grabitReady, grabitStorages, setGrabitSettings, type GrabitSettings, type GrabitStorage } from '../sources/grabit';

const ROLE: Record<string, string> = { admin: '管理員', editor: '編輯者', viewer: '檢視者' };

/** 設定 → Grabit：網址、金鑰、存檔資料夾 */
export default function GrabitSettingsPanel() {
  const [s, setS] = useState<GrabitSettings>(getGrabitSettings());
  const [show, setShow] = useState(false);
  const [status, setStatus] = useState<{ text: string; ok: boolean } | null>(null);
  /** undefined＝還沒讀；null＝這個 Grabit 版本不支援選空間 */
  const [storages, setStorages] = useState<GrabitStorage[] | null | undefined>(undefined);

  const loadStorages = async (cur = s) => {
    if (!grabitReady(cur)) return;
    try {
      setStorages(await grabitStorages(cur));
    } catch {
      setStorages(undefined);
    }
  };
  useEffect(() => {
    loadStorages();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const save = (patch: Partial<GrabitSettings>) => {
    const next = { ...s, ...patch };
    setS(next);
    setGrabitSettings(next);
    setStatus(null);
  };

  const test = async () => {
    setStatus({ text: '測試中…', ok: true });
    try {
      const me = await grabitMe(s);
      const role = ROLE[me.role] ?? me.role;
      setStatus(
        me.role === 'viewer'
          ? { text: `已連線：${me.name ?? me.email}（${role}）。可以匯入 PDF，但檢視者不能存檔到 Grabit。`, ok: false }
          : { text: `已連線：${me.name ?? me.email}（${role}）。可以匯入 PDF，也可以存到 Grabit。`, ok: true },
      );
      loadStorages();
    } catch (e) {
      setStatus({ text: (e as Error).message, ok: false });
    }
  };

  return (
    <>
      <div className="small muted">
        連接你自己的 Grabit：可以從 Grabit 挑 PDF 加入文獻池，也可以把文獻存回 Grabit。
        金鑰在 Grabit 的「個人設定 → 外部連線金鑰」產生，只存在這個瀏覽器、只會送到你填的 Grabit 網址。
      </div>
      <div className="grid2" style={{ marginTop: 8 }}>
        <label className="field"><span>Grabit 網址</span>
          <input type="text" placeholder="https://grabit.xxx.workers.dev" value={s.url} onChange={(e) => save({ url: e.target.value.trim() })} autoComplete="off" />
        </label>
        <label className="field"><span>金鑰（gbt_ 開頭）</span>
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <input type={show ? 'text' : 'password'} placeholder="gbt_…" value={s.token} onChange={(e) => save({ token: e.target.value.trim() })} autoComplete="off" />
            <button className="btn ghost small" onClick={() => setShow((v) => !v)}>{show ? '隱藏' : '顯示'}</button>
          </div>
        </label>
        <label className="field"><span>存檔資料夾（選填，不填照 Grabit 規則）</span>
          <input type="text" placeholder="例如 文獻/Research Canvas" value={s.folder} onChange={(e) => save({ folder: e.target.value })} autoComplete="off" />
        </label>
        <label className="field"><span>存到哪個雲端空間</span>
          {storages ? (
            <select value={s.storage ?? ''} onChange={(e) => save({ storage: e.target.value ? Number(e.target.value) : null })}>
              <option value="">照 Grabit 的設定（手動上傳的空間或預設空間）</option>
              {storages.map((x) => (
                <option key={x.id} value={x.id} disabled={!x.ready}>
                  {x.name}（{x.type_label}）{x.is_default ? '・預設' : ''}{x.ready ? '' : '・尚未授權'}
                </option>
              ))}
            </select>
          ) : (
            <span className="small muted" style={{ paddingTop: 6 }}>
              {storages === null ? '這個 Grabit 版本還不能選空間，請先更新 Grabit' : '按「測試連線」後可以選擇'}
            </span>
          )}
        </label>
      </div>
      <div className="row" style={{ marginTop: 6 }}>
        <button className="btn small" onClick={test} disabled={!s.url || !s.token}>測試連線</button>
        {status && <span className={'small ' + (status.ok ? '' : 'warn-text')}>{status.text}</span>}
      </div>
    </>
  );
}
