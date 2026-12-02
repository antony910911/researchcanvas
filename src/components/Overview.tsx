import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import { PURPOSES } from '../domain/purposes';
import type { Question } from '../domain/types';

/** 縱觀整個白板：依四種研究目的歸納便利貼 */
export default function Overview({ projectId, onSelect, onDemo }: { projectId: string; onSelect: (id: string) => void; onDemo: () => void }) {
  const qs = useLiveQuery(() => db.questions.where('projectId').equals(projectId).toArray(), [projectId]);
  const runs = useLiveQuery(() => db.modelRuns.where('projectId').equals(projectId).toArray(), [projectId]);
  if (!qs) return null;
  const unclassified = qs.filter((q) => q.purposes.length === 0);
  const item = (q: Question) => (
    <li key={q.id}>
      <a href="#" onClick={(e) => { e.preventDefault(); onSelect(q.id); }} style={{ color: 'inherit' }}>{q.text || '（空白問題）'}</a>
      {q.purposes.some((t) => t.source === 'ai') && <span className="muted small"> · AI 建議</span>}
    </li>
  );
  const cost = runs?.reduce((s, r) => s + r.costUsd, 0) ?? 0;
  return (
    <>
      <div className="section">
        <h3>白板總覽</h3>
        <div className="small muted">選取便利貼可查看證據。按上方「歸納目的」讓 AI 為未手動分類的卡片建議目的。</div>
      </div>
      {PURPOSES.map((p) => {
        const list = qs.filter((q) => q.purposes.some((t) => t.purpose === p.id));
        return (
          <div className="section" key={p.id}>
            <h3><span className="grow">{p.label}</span><span className="badge">{list.length}</span></h3>
            <div className="small muted" style={{ marginBottom: 6 }}>{p.hint}｜完成標準：{p.done}</div>
            {list.length > 0 && <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>{list.map(item)}</ul>}
          </div>
        );
      })}
      <div className="section">
        <h3><span className="grow">未分類</span><span className="badge">{unclassified.length}</span></h3>
        {unclassified.length > 0 && <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>{unclassified.map(item)}</ul>}
      </div>
      <div className="section small muted">
        AI 呼叫 {runs?.length ?? 0} 次 · 估計費用 US${cost.toFixed(4)}
        {runs?.some((r) => r.isMock) && '（Mock 不計費）'}
        <div style={{ marginTop: 10 }}>
          <button className="btn small" onClick={onDemo}>另建一個 MOCK 示範專案</button>
        </div>
      </div>
    </>
  );
}
