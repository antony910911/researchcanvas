// 知識收斂：先產生預覽，使用者勾選、可以改文字，按「放上白板」才寫入。
import { useEffect, useState } from 'react';
import { getActiveProvider } from '../ai/registry';
import { db } from '../db/db';
import { undoable } from '../db/history';
import type { ID, InsightKind } from '../domain/types';
import { MAX_NOTES, placeInsights, runSynthesis, type SynthesisPreview } from '../services/synthesisService';
import { Dialog, MockBadge, useToast } from './ui';

export const INSIGHT_KIND: Record<InsightKind, { label: string; icon: string; desc: string }> = {
  knowledge: { label: '知識', icon: '📘', desc: '目前可以確定什麼' },
  conflict: { label: '矛盾', icon: '⚡', desc: '哪些結果互相衝突' },
  hypothesis: { label: '假說', icon: '💡', desc: '值得驗證的新觀點' },
  gap: { label: '未解問題', icon: '❓', desc: '還不知道什麼' },
};
export const EVIDENCE_LEVEL = {
  ok: { label: '有依據', cls: 'ok', title: '來源結論都已通過原文比對' },
  partial: { label: '部分待查核', cls: 'warn', title: '有些來源結論待查核、證據不足，或原文只部分支持' },
  none: { label: '推論', cls: '', title: '假說與未解問題沒有直接證據，是根據便利貼推出來的' },
} as const;

export default function SynthesizeDialog({ projectId, questionIds, scope, onClose, onPlaced }: {
  projectId: ID; questionIds: ID[]; scope: 'selection' | 'board'; onClose: () => void; onPlaced: () => void;
}) {
  const toast = useToast();
  const provider = getActiveProvider();
  const [busy, setBusy] = useState(false);
  const [pv, setPv] = useState<SynthesisPreview | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [edits, setEdits] = useState<Record<number, { title: string; body: string }>>({});
  const [gapsAsQuestions, setGapsAsQuestions] = useState(true);
  const [texts, setTexts] = useState<Map<ID, string>>(new Map());

  useEffect(() => {
    db.questions.bulkGet(questionIds).then((qs) => setTexts(new Map(qs.filter((q) => !!q).map((q) => [q!.id, q!.text]))));
  }, [questionIds]);
  const usable = [...texts.values()].filter((t) => t.trim()).length;

  const run = async () => {
    setBusy(true);
    try {
      const r = await runSynthesis(provider, projectId, questionIds);
      setPv(r);
      setPicked(new Set(r.cards.map((_, i) => i)));
      setEdits({});
      if (!r.cards.length) toast('AI 沒有整理出有依據的卡片，可以多回答幾張便利貼後再試', true);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const place = async () => {
    if (!pv) return;
    const chosen = [...picked].sort((a, b) => a - b);
    const withEdits: SynthesisPreview = { ...pv, cards: pv.cards.map((c, i) => (edits[i] ? { ...c, ...edits[i] } : c)) };
    const r = await undoable(projectId, '知識收斂', () => placeInsights(withEdits, chosen, { gapsAsQuestions }));
    toast(`已放上白板：${r.cards} 張卡片${r.questions ? `、${r.questions} 張問題便利貼` : ''}（可以按 ↶ 復原）`);
    onPlaced();
    onClose();
  };

  const toggle = (i: number) => {
    const n = new Set(picked);
    if (n.has(i)) n.delete(i);
    else n.add(i);
    setPicked(n);
  };

  return (
    <Dialog title="🧩 知識收斂" onClose={onClose}>
      {!pv && (
        <div className="stack synth">
          <div className="howto">
            把{scope === 'selection' ? `選取的 ${usable} 張便利貼` : `整張白板的 ${usable} 張便利貼`}和它們的答案、證據交給 AI，整理成：
            <ul style={{ margin: '6px 0 0 18px' }}>
              {(Object.keys(INSIGHT_KIND) as InsightKind[]).map((k) => (
                <li key={k}>{INSIGHT_KIND[k].icon} {INSIGHT_KIND[k].label}卡：{INSIGHT_KIND[k].desc}</li>
              ))}
            </ul>
            <div style={{ marginTop: 6 }}>
              每張卡片都連回它依據的便利貼、答案版本與證據。AI 的整理會先給你預覽，勾選後才放上白板，不會修改既有的便利貼。
              {scope === 'board' && ' 想只整理其中一群：在白板上按住 Shift 拖拉框選（iPad 按「框選」），再按「知識收斂」。'}
            </div>
            {usable > MAX_NOTES && <div style={{ color: 'var(--warn)', marginTop: 6 }}>一次最多整理 {MAX_NOTES} 張，超過的不會送出。</div>}
          </div>
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <span className="small muted">使用：{provider.label}（1 次 AI 呼叫）</span>
            <button className="btn primary" onClick={run} disabled={busy || usable < 2}>
              {busy ? '整理中…' : usable < 2 ? '至少要兩張寫了問題的便利貼' : '開始整理'}
            </button>
          </div>
        </div>
      )}

      {pv && (
        <div className="stack synth">
          <div className="small muted">
            {pv.isMock && <MockBadge title="Mock 規則模擬，非真實模型" />} {pv.provider}/{pv.model} · 整理了 {pv.noteCount} 張便利貼
            {pv.skippedNotes > 0 && `（${pv.skippedNotes} 張超過上限沒有送出）`}
            {pv.dropped > 0 && ` · ${pv.dropped} 張卡片沒有可靠來源，已略過`}
          </div>
          {pv.cards.length === 0 && <div className="muted">沒有整理出有依據的卡片。</div>}
          {(Object.keys(INSIGHT_KIND) as InsightKind[]).map((k) => {
            const list = pv.cards.map((c, i) => ({ c, i })).filter((x) => x.c.kind === k);
            if (!list.length) return null;
            return (
              <div key={k}>
                <div className="group-title">{INSIGHT_KIND[k].icon} {INSIGHT_KIND[k].label}（{list.length}）<span className="muted" style={{ fontWeight: 400 }}> · {INSIGHT_KIND[k].desc}</span></div>
                {list.map(({ c, i }) => {
                  const e = edits[i] ?? { title: c.title, body: c.body };
                  const lvl = EVIDENCE_LEVEL[c.evidenceLevel];
                  return (
                    <div key={i} className={`insight-preview kind-${k}` + (picked.has(i) ? '' : ' off')}>
                      <label className="row" style={{ gap: 8, alignItems: 'flex-start' }}>
                        <input type="checkbox" checked={picked.has(i)} onChange={() => toggle(i)} style={{ marginTop: 6 }} />
                        <div style={{ flex: 1 }} className="stack">
                          <input type="text" value={e.title} onChange={(ev) => setEdits({ ...edits, [i]: { ...e, title: ev.target.value } })} />
                          <textarea rows={3} value={e.body} onChange={(ev) => setEdits({ ...edits, [i]: { ...e, body: ev.target.value } })} />
                        </div>
                      </label>
                      <div className="row small" style={{ gap: 4, marginTop: 4, flexWrap: 'wrap' }}>
                        <span className={'badge ' + lvl.cls} title={lvl.title}>{lvl.label}</span>
                        {c.sources.map((s) => (
                          <span key={s.questionId} className="badge" title={texts.get(s.questionId)}>
                            ← {(texts.get(s.questionId) ?? '').slice(0, 16)}{(texts.get(s.questionId) ?? '').length > 16 ? '…' : ''}{s.claimIds.length ? `（${s.claimIds.length} 個結論）` : ''}
                          </span>
                        ))}
                      </div>
                      {c.warnings.map((w) => <div key={w} className="small" style={{ color: 'var(--warn)' }}>{w}</div>)}
                    </div>
                  );
                })}
              </div>
            );
          })}
          {pv.duplicates.length > 0 && (
            <div className="howto">
              <strong>這些便利貼問的是同一件事</strong>（可以考慮合併或刪掉其中幾張，這裡不會自動改）
              <ul style={{ margin: '6px 0 0 18px' }}>
                {pv.duplicates.map((g, i) => <li key={i}>{g.texts.join('／')}</li>)}
              </ul>
            </div>
          )}
          {pv.cards.some((c) => c.kind === 'gap') && (
            <label className="row small" style={{ gap: 8 }}>
              <input type="checkbox" checked={gapsAsQuestions} onChange={(e) => setGapsAsQuestions(e.target.checked)} />
              未解問題放成問題便利貼（之後可以直接找答案、追問）
            </label>
          )}
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button className="btn" onClick={run} disabled={busy}>{busy ? '整理中…' : '重新整理'}</button>
            <button className="btn primary" onClick={place} disabled={!picked.size}>放上白板（{picked.size} 張）</button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
