// 審查小組：六個 AI 角色一起審一張便利貼（1 次 AI）
import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { getActiveProvider } from '../ai/registry';
import { db } from '../db/db';
import { undoable } from '../db/history';
import { PURPOSES } from '../domain/purposes';
import { REVIEWER_BY_ID, REVIEWER_IDS, REVIEWERS, type ReviewerId } from '../domain/reviewers';
import type { Question } from '../domain/types';
import { addFollowUp, reviewQuestion } from '../services/questionEngine';
import { Fold, MockBadge, useToast } from './ui';

const ROLES_KEY = 'rc.reviewRoles';
const loadRoles = (): ReviewerId[] => {
  try {
    const v = JSON.parse(localStorage.getItem(ROLES_KEY) ?? 'null');
    if (Array.isArray(v)) return v.filter((x): x is ReviewerId => REVIEWER_IDS.includes(x));
  } catch {
    /* ignore */
  }
  return [...REVIEWER_IDS];
};

export default function ReviewPanel({ q }: { q: Question }) {
  const toast = useToast();
  const provider = getActiveProvider();
  const [roles, setRoles] = useState<ReviewerId[]>(loadRoles);
  const [busy, setBusy] = useState(false);
  const children = useLiveQuery(() => db.questions.where('projectId').equals(q.projectId).filter((x) => x.origin?.parentId === q.id).toArray(), [q.id]);
  const added = new Set(children?.map((c) => c.text));
  const rev = q.reviews;
  const stale = rev && !rev.key.startsWith(`${q.text}|${q.latestAnswerId ?? '-'}|`);

  const toggle = (id: ReviewerId) => {
    const next = roles.includes(id) ? roles.filter((r) => r !== id) : REVIEWER_IDS.filter((r) => r === id || roles.includes(r));
    setRoles(next);
    try {
      localStorage.setItem(ROLES_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  const ask = async (force = false) => {
    setBusy(true);
    try {
      await reviewQuestion(provider, q.id, roles, force);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const add = async (role: ReviewerId) => {
    const s = rev!.items.find((x) => x.role === role)!.question!;
    await undoable(q.projectId, '加入審查建議', () => addFollowUp(q.id, s, { by: 'ai_review', role }));
    toast(`已加到白板，連線標上「${REVIEWER_BY_ID[role].label}」`);
  };

  return (
    <Fold id="ev.reviewers" title={`🧑‍⚖️ 審查小組${rev ? `（${rev.items.length} 位）` : ''}`}
      extra={rev?.isMock ? <MockBadge title="Mock provider 用模板產生" /> : undefined}>
      <div className="small muted" style={{ marginBottom: 6 }}>
        讓不同角色從各自的角度挑這個問題{q.latestAnswerId ? '和答案' : ''}的毛病、建議下一步。選幾個角色都只用 1 次 AI；意見是 AI 推論，不是文獻證據。
      </div>
      <div className="row" style={{ gap: 4, marginBottom: 8 }}>
        {REVIEWERS.map((r) => (
          <button key={r.id} className={'chip' + (roles.includes(r.id) ? ' on' : '')} title={r.lens} onClick={() => toggle(r.id)}>
            {r.icon} {r.label}
          </button>
        ))}
      </div>
      <div className="row" style={{ gap: 6 }}>
        <button className="btn small" onClick={() => ask(!!rev && !stale)} disabled={busy || !roles.length}>
          {busy ? '審查中…' : rev ? (stale ? '問題或答案改過了，重新審查' : '重新審查') : '請審查小組看看'}{provider.isMock ? '（MOCK）' : ''}
        </button>
      </div>
      {rev && (
        <div className="stack" style={{ marginTop: 8 }}>
          {rev.items.map((it) => {
            const r = REVIEWER_BY_ID[it.role];
            const done = it.question ? added.has(it.question.text) : false;
            return (
              <div key={it.role} className="review-card">
                <div className="review-head" title={r.lens}>{r.icon} {r.label}</div>
                <ul>{it.comments.map((c, i) => <li key={i}>{c}</li>)}</ul>
                {it.question && (
                  <div className="followup">
                    <div className="grow">
                      <span className={`ptag p-${it.question.purpose}`} style={{ marginRight: 6 }}>{PURPOSES.find((p) => p.id === it.question!.purpose)?.label}</span>
                      {it.question.text}
                      {it.question.why && <div className="small muted">💭 {it.question.why}</div>}
                    </div>
                    <button className="btn small" onClick={() => add(it.role)} disabled={done}>{done ? '已加入' : '＋ 加到白板'}</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Fold>
  );
}
