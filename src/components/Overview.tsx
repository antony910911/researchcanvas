import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import { PURPOSES } from '../domain/purposes';
import type { ExploreStatus, Question } from '../domain/types';
import { EXPLORE } from './explore';
import { Fold } from './ui';

/** 進度條的顏色順序：已確認、待驗證、證據不足、尚未探索（不值得繼續不算） */
const BAR: { st: ExploreStatus; color: string }[] = [
  { st: 'confirmed', color: 'var(--ok)' },
  { st: 'to_verify', color: 'var(--warn, #f0b429)' },
  { st: 'insufficient', color: 'var(--bad)' },
  { st: 'open', color: 'var(--border-strong)' },
];
const statusOf = (q: Question): ExploreStatus => q.explore ?? 'open';

function Progress({ list }: { list: Question[] }) {
  const live = list.filter((q) => statusOf(q) !== 'dropped');
  if (!live.length) return null;
  const n = (st: ExploreStatus) => live.filter((q) => statusOf(q) === st).length;
  const tip = BAR.map((b) => `${EXPLORE[b.st].label} ${n(b.st)}`).join('、');
  return (
    <span className="ov-bar" title={tip} aria-label={tip}>
      {BAR.map((b) => n(b.st) > 0 && <span key={b.st} style={{ flex: n(b.st), background: b.color }} />)}
    </span>
  );
}

/** 縱觀整個白板：依四種研究目的歸納便利貼，預設收合，只看數量與進度 */
export default function Overview({ projectId, onSelect, onDemo }: { projectId: string; onSelect: (id: string) => void; onDemo: () => void }) {
  const qs = useLiveQuery(() => db.questions.where('projectId').equals(projectId).toArray(), [projectId]);
  const runs = useLiveQuery(() => db.modelRuns.where('projectId').equals(projectId).count(), [projectId]);
  if (!qs) return null;
  const groups = [
    ...PURPOSES.map((p) => ({ id: p.id, label: p.label, tip: `${p.hint}｜完成標準：${p.done}`, cls: `p-${p.id}`, list: qs.filter((q) => q.purposes.some((t) => t.purpose === p.id)) })),
    { id: 'none', label: '未分類', tip: '還沒有研究目的的便利貼', cls: '', list: qs.filter((q) => q.purposes.length === 0) },
  ].filter((g) => g.id !== 'none' || g.list.length > 0);
  const done = qs.filter((q) => statusOf(q) === 'confirmed').length;

  return (
    <>
      <div className="section">
        <h3><span className="grow">白板總覽</span><span className="small muted">{qs.length} 張 · 已確認 {done}</span></h3>
        <div className="small muted ov-legend">
          點一張便利貼看證據。進度條：{BAR.map((b) => <span key={b.st}><i style={{ background: b.color }} />{EXPLORE[b.st].label}</span>)}
        </div>
      </div>
      {groups.map((g) => (
        <Fold key={g.id} id={'ov.' + g.id}
          title={<span className="ov-title" title={g.tip}><span className={'ov-dot ' + g.cls} />{g.label}<span className="muted">（{g.list.length}）</span></span>}
          extra={<Progress list={g.list} />}>
          {g.list.length === 0 ? (
            <div className="small muted">還沒有便利貼</div>
          ) : (
            <ul className="ov-list">
              {g.list.map((q) => {
                const e = EXPLORE[statusOf(q)];
                return (
                  <li key={q.id}>
                    <button className={'ov-item ' + (statusOf(q) === 'dropped' ? 'dropped' : '')} onClick={() => onSelect(q.id)} title={`${q.text}\n狀態：${e.label}`}>
                      <span className={'ov-st ' + e.cls}>{e.icon}</span>
                      <span className="ov-text">{q.text || '（空白問題）'}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Fold>
      ))}
      <div className="section small muted row" style={{ justifyContent: 'space-between' }}>
        <span>AI 已用 {runs ?? 0} 次</span>
        <button className="btn ghost small" onClick={onDemo}>MOCK 示範專案</button>
      </div>
    </>
  );
}
