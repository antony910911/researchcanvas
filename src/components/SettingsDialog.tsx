import { useState } from 'react';
import { getActiveProvider, PROVIDERS, setActiveProvider } from '../ai/registry';
import type { HealthStatus, ProviderId } from '../ai/types';
import { Dialog } from './ui';

export default function SettingsDialog({ onClose }: { onClose: () => void }) {
  const [active, setActive] = useState<ProviderId>(getActiveProvider().id);
  const [health, setHealth] = useState<Record<string, HealthStatus>>({});

  const test = async (id: ProviderId) => {
    const p = PROVIDERS.find((x) => x.id === id)!;
    setHealth({ ...health, [id]: await p.healthCheck() });
  };

  return (
    <Dialog title="設定" onClose={onClose} footer={<button className="btn primary" onClick={onClose}>完成</button>}>
      <div className="stack">
        <div className="small muted">
          AI 模型透過 adapter 介面切換。M0 只有 Mock 可用；Claude / GPT / Gemini / Ollama 將在 M2 實作，
          雲端模型的 API key 只會存在金鑰代理（伺服器或本機服務），不會存在瀏覽器。
        </div>
        {PROVIDERS.map((p) => (
          <div key={p.id} className="row" style={{ justifyContent: 'space-between', borderBottom: '1px solid var(--sunken)', padding: '6px 0' }}>
            <label className="row" style={{ gap: 8, opacity: p.implemented ? 1 : 0.55 }}>
              <input
                type="radio"
                name="provider"
                disabled={!p.implemented}
                checked={active === p.id}
                onChange={() => { setActive(p.id); setActiveProvider(p.id); }}
              />
              {p.label}
              {!p.implemented && <span className="badge">M2</span>}
              {p.isMock && <span className="badge mock">MOCK</span>}
            </label>
            <span className="row" style={{ gap: 6 }}>
              {health[p.id] && <span className={'badge ' + (health[p.id].ok ? 'ok' : 'bad')}>{health[p.id].message}</span>}
              <button className="btn small" onClick={() => test(p.id)}>連線測試</button>
            </span>
          </div>
        ))}
        <div className="small muted" style={{ marginTop: 12 }}>
          資料儲存：目前存在此瀏覽器的 IndexedDB（本機）。請定期「匯出 JSON」備份；跨裝置同步規劃於 M3。
        </div>
      </div>
    </Dialog>
  );
}
