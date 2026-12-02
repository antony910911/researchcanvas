// 問題引擎：輸入研究主題與目的，AI 提出第一輪問題草稿；勾選、修改後才放上白板。
import { useState } from 'react';
import { getActiveProvider } from '../ai/registry';
import { undoable } from '../db/history';
import { PURPOSES } from '../domain/purposes';
import type { Project, Purpose, QuestionSuggestion } from '../domain/types';
import { draftFirstRound, placeFirstRound, PURPOSE_NOTE_COLOR, type FirstRoundDraft } from '../services/questionEngine';
import { combinedSource } from '../sources';
import { Dialog, MockBadge, useToast } from './ui';

interface Row extends QuestionSuggestion {
  key: number;
  on: boolean;
}

export default function QuestionEngineDialog({ project, poolSize, onClose, onPlaced }: {
  project: Project;
  poolSize: number;
  onClose: () => void;
  onPlaced: (ids: string[]) => void;
}) {
  const toast = useToast();
  const provider = getActiveProvider();
  const [topic, setTopic] = useState(project.topic);
  const [aim, setAim] = useState(project.aim ?? '');
  const [searchIfEmpty, setSearchIfEmpty] = useState(true);
  const [step, setStep] = useState<string | null>(null);
  const [draft, setDraft] = useState<FirstRoundDraft | null>(null);
  const [rows, setRows] = useState<Row[]>([]);

  const generate = async () => {
    setStep('準備中…');
    try {
      const d = await draftFirstRound(provider, project.id, { topic, aim, searchIfEmpty, source: combinedSource, onStep: setStep });
      setDraft(d);
      setRows(d.questions.map((q, i) => ({ ...q, key: i, on: true })));
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setStep(null);
    }
  };

  const patch = (key: number, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));
  const addRow = (purpose: Purpose) => setRows((rs) => [...rs, { key: Date.now(), purpose, text: '', why: '自己加的問題', on: true }]);
  const picked = rows.filter((r) => r.on && r.text.trim());

  const place = async () => {
    if (!draft || !picked.length) return;
    const ids = await undoable(project.id, `放上第一輪問題（${picked.length} 張）`, () => placeFirstRound(project.id, picked, draft.isMock));
    toast(`已放上 ${ids.length} 張便利貼。可以按 📚 對應文獻 讓每張便利貼在文獻池裡找答案`);
    onPlaced(ids);
    onClose();
  };

  return (
    <Dialog title="🧭 AI 提出第一輪問題" onClose={step ? () => {} : onClose}
      footer={draft && (
        <>
          <span className="small muted grow">已勾選 {picked.length} 個問題 · 放上白板後可以再改、刪，也能按 ↶ 復原</span>
          <button className="btn" onClick={() => setDraft(null)} disabled={!!step}>重新產生</button>
          <button className="btn primary" onClick={place} disabled={!picked.length}>放上白板（{picked.length}）</button>
        </>
      )}>
      {!draft ? (
        <>
          <div className="small muted" style={{ marginBottom: 10 }}>
            剛進一個陌生題目時，最難的往往是不知道該問什麼。AI 會依「建立地圖、找方法、找數字、找缺口」四種目的，各提出 3–4 個問題當起點。
            這些只是問題，還沒有答案；你看過、勾選、修改後才會放上白板。
          </div>
          <label className="field"><span>研究主題</span>
            <textarea value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="例如：厭氧醱酵虛擬生物感測的發展現況" style={{ minHeight: 56 }} />
          </label>
          <label className="field"><span>研究目的（選填，寫得越具體，問題越貼近你要的）</span>
            <textarea value={aim} onChange={(e) => setAim(e.target.value)} placeholder="例如：評估是否值得投入，並找出未來可以做的研究方向" style={{ minHeight: 48 }} />
          </label>
          {poolSize === 0 ? (
            <label className="row small" style={{ gap: 6, margin: '4px 0 10px' }}>
              <input type="checkbox" checked={searchIfEmpty} onChange={(e) => setSearchIfEmpty(e.target.checked)} />
              文獻池是空的：先用主題初步檢索 PubMed／Europe PMC（各 15 篇）並加入文獻池，讓問題貼近這個領域的用語
            </label>
          ) : (
            <div className="small muted" style={{ margin: '4px 0 10px' }}>會參考文獻池裡前 {Math.min(poolSize, 20)} 篇的標題與摘要開頭（只用來了解領域，不當作答案）。</div>
          )}
          <button className="btn primary" onClick={generate} disabled={!!step || !topic.trim()}>
            {step ?? '產生第一輪問題'}{provider.isMock && !step ? '（MOCK）' : ''}
          </button>
          <div className="small muted" style={{ marginTop: 8 }}>
            會用 {poolSize === 0 && searchIfEmpty ? '2' : '1'} 次 AI 呼叫{provider.isMock ? '；目前是 MOCK 模式，問題由固定模板產生' : ''}。
          </div>
        </>
      ) : (
        <>
          <div className="row small muted" style={{ marginBottom: 8, gap: 6 }}>
            {draft.isMock && <MockBadge title="Mock provider 用模板產生，非真實模型" />}
            <span>
              {draft.searched !== null ? `已初步檢索並加入 ${draft.searched} 篇；` : ''}
              參考了 {draft.paperCount} 篇文獻的標題與摘要。以下都是「尚未探索」的問題，不是結論。
            </span>
          </div>
          <div className="qe-grid">
            {PURPOSES.map((p) => {
              const list = rows.filter((r) => r.purpose === p.id);
              return (
                <section key={p.id} className="qe-col" style={{ ['--pc' as string]: PURPOSE_NOTE_COLOR[p.id] }}>
                  <h4>{p.label} <span className="muted">· {p.hint}</span></h4>
                  {list.map((r) => (
                    <div key={r.key} className={'qe-row' + (r.on ? '' : ' off')}>
                      <input type="checkbox" checked={r.on} onChange={(e) => patch(r.key, { on: e.target.checked })} aria-label="放上白板" />
                      <div className="grow">
                        <textarea value={r.text} onChange={(e) => patch(r.key, { text: e.target.value })} rows={2} placeholder="寫下問題…" />
                        {r.why && <div className="small muted" title="AI 的理由（推論）">💭 {r.why}</div>}
                      </div>
                    </div>
                  ))}
                  <button className="btn ghost small" onClick={() => addRow(p.id)}>＋ 自己加一題</button>
                </section>
              );
            })}
          </div>
        </>
      )}
    </Dialog>
  );
}
