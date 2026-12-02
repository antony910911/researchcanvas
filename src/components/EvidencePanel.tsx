import { useLiveQuery } from 'dexie-react-hooks';
import { NoteSwatches } from './Canvas';
import { useEffect, useRef, useState } from 'react';
import { getActiveProvider } from '../ai/registry';
import { db } from '../db/db';
import { deleteQuestion, updateQuestion } from '../db/repo';
import { undoable } from '../db/history';
import { PURPOSES } from '../domain/purposes';
import type { Answer, Chunk, Claim, ClaimKind, Evidence, Paper, Purpose, Question, ReviewStatus } from '../domain/types';
import { analyzeQuestion } from '../services/questionService';
import { useOpenPaper } from './PaperViewer';
import ImportCheckView from './ImportCheckView';
import NoteSearch from './NoteSearch';
import { EXPLORE, EXPLORE_ORDER, ORIGIN_LABEL } from './explore';
import ReviewPanel from './ReviewPanel';
import AutoResearchDialog from './AutoResearchDialog';
import { REVIEWER_BY_ID } from '../domain/reviewers';
import { addFollowUp, suggestFollowUps } from '../services/questionEngine';
import { Fold, MockBadge, useToast } from './ui';

const KIND: Record<ClaimKind, { label: string; desc: string }> = {
  fact: { label: '事實', desc: '原文直接陳述的觀察或數據' },
  author_interpretation: { label: '作者解釋', desc: '作者在討論／限制段落中的詮釋' },
  ai_inference: { label: 'AI 推論', desc: 'AI 綜合後的推論，原文沒有直接說' },
};
const SUPPORT: Record<NonNullable<Claim['support']>['verdict'], { label: string; cls: string; title: string }> = {
  supports: { label: '原文支持', cls: 'ok', title: 'AI 判斷引用的原文支持這個結論（仍請人工確認）' },
  partial: { label: '部分支持', cls: 'warn', title: '原文只支持一部分，或數值、條件、因果、統計顯著性有出入' },
  contradicts: { label: '原文相反', cls: 'bad', title: '引用的原文與這個結論相反' },
  unrelated: { label: '原文沒談到', cls: 'bad', title: '引用的原文沒有談到這個結論的內容' },
};

const STATUS: Record<Claim['status'], { label: string; cls: string }> = {
  ok: { label: '引文已比對', cls: 'ok' },
  needs_check: { label: '待查核', cls: 'warn' },
  insufficient_evidence: { label: '證據不足', cls: 'bad' },
};
const REVIEW: { id: ReviewStatus; label: string }[] = [
  { id: 'unreviewed', label: '未審核' },
  { id: 'in_review', label: '審核中' },
  { id: 'needs_check', label: '需再查核' },
  { id: 'verified', label: '人工已確認' },
];
const SECTION_LABEL: Record<string, string> = {
  abstract: '摘要', introduction: '前言', methods: '方法', results: '結果', discussion: '討論',
  limitations: '限制', supplementary: '補充資料', claims: '請求項', other: '其他',
};

function Highlighted({ text, start, end }: { text: string; start?: number; end?: number }) {
  if (start === undefined || end === undefined) return <>{text}</>;
  return (
    <>
      {text.slice(0, start)}
      <mark>{text.slice(start, end)}</mark>
      {text.slice(end)}
    </>
  );
}

function EvidenceCard({ e, index, chunk, paper, active, refEl }: { e: Evidence; index: number; chunk?: Chunk; paper?: Paper; active: boolean; refEl: (el: HTMLDivElement | null) => void }) {
  const ok = e.verification === 'verified_quote';
  const openPaper = useOpenPaper();
  return (
    <div className={'ev' + (active ? ' active' : '')} ref={refEl}>
      <div className="row" style={{ gap: 4 }}>
        <strong>E{index}</strong>
        <span className={'badge ' + (ok ? 'ok' : 'bad')}>{ok ? '原文比對通過' : '比對失敗'}</span>
        <span className="badge">{SECTION_LABEL[e.section] ?? e.section}</span>
        <span className="badge">{e.textScope === 'full_text' ? '全文' : '僅摘要'}</span>
        {e.page !== null && <span className="badge">p.{e.page}</span>}
        {paper?.isMock && <MockBadge title="虛構文獻" />}
        {paper && (
          <button className="btn ghost small" style={{ marginLeft: 'auto' }}
            onClick={() => openPaper({ paperId: e.paperId, chunkId: e.chunkId, highlight: ok && e.quoteStart !== undefined ? { start: e.quoteStart, end: e.quoteEnd! } : undefined })}>
            開啟原文
          </button>
        )}
      </div>
      <div style={{ marginTop: 4, fontWeight: 500 }}>{paper?.title ?? '（找不到文獻）'}</div>
      <div className="muted small">
        {[e.pmid && `PMID ${e.pmid}`, e.doi && `DOI ${e.doi}`].filter(Boolean).join(' · ') || '無 PMID / DOI'}
      </div>
      {!ok && <div className="small" style={{ color: 'var(--bad)', marginTop: 4 }}>{e.verificationNote}：「{e.quote}」</div>}
      {chunk && (
        <div className="ctx">
          <Highlighted text={chunk.text} start={e.quoteStart} end={e.quoteEnd} />
        </div>
      )}
    </div>
  );
}

function AnswerView({ answer }: { answer: Answer }) {
  const chunks = useLiveQuery(() => db.chunks.bulkGet(answer.evidence.map((e) => e.chunkId)), [answer.id]);
  const papers = useLiveQuery(() => db.papers.bulkGet(answer.evidence.map((e) => e.paperId)), [answer.id]);
  const [active, setActive] = useState<string | null>(null);
  const refs = useRef(new Map<string, HTMLDivElement>());
  const evIndex = new Map(answer.evidence.map((e, i) => [e.id, i + 1]));

  const [evOpen, setEvOpen] = useState<boolean | undefined>(undefined);
  const goto = (id: string) => {
    setActive(id);
    setEvOpen(true); // 證據區收起時先展開
    setTimeout(() => refs.current.get(id)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 30);
  };

  const groups: ClaimKind[] = ['fact', 'author_interpretation', 'ai_inference'];
  return (
    <>
      <Fold id="ev.claims" defaultOpen title={`結論（${answer.claims.length}）`}
        extra={<>{answer.isMock && <MockBadge title="Mock provider 產生，非真實模型" />}<span className="badge">池 v{answer.poolVersion}</span></>}>
        <div className="small muted" style={{ marginBottom: 6 }}>
          {answer.provider}/{answer.model} · {new Date(answer.createdAt).toLocaleString()}
          {answer.retrievalMode && <> · 找段落：{answer.retrievalMode === 'hybrid' ? '關鍵字＋語意' : '關鍵字'}</>}
          {answer.retrievalNote && <div>{answer.retrievalNote}</div>}
          {answer.supportCheck && 'error' in answer.supportCheck && <div style={{ color: 'var(--warn)' }}>{answer.supportCheck.error}</div>}
        </div>
        {groups.map((g) => {
          const list = answer.claims.filter((c) => c.kind === g);
          if (!list.length) return null;
          return (
            <div key={g}>
              <div className="group-title" title={KIND[g].desc}>{KIND[g].label} <span className="muted" style={{ fontWeight: 400 }}>· {KIND[g].desc}</span></div>
              {list.map((c) => (
                <div key={c.id} className={'claim kind-' + c.kind}>
                  <div className="claim-head">
                    <span className={'badge ' + STATUS[c.status].cls}>{STATUS[c.status].label}</span>
                    {c.relation === 'refutes' && <span className="badge bad">反駁</span>}
                    {c.support && <span className={'badge ' + SUPPORT[c.support.verdict].cls} title={SUPPORT[c.support.verdict].title}>{SUPPORT[c.support.verdict].label}</span>}
                    {c.evidenceIds.map((id) => (
                      <span key={id} className="ref" onClick={() => goto(id)}>E{evIndex.get(id)}</span>
                    ))}
                  </div>
                  <div>{c.text}</div>
                  {c.support && c.support.verdict !== 'supports' && c.support.rationale && (
                    <div className="small muted" style={{ marginTop: 4 }}>支持度：{c.support.rationale}</div>
                  )}
                  {c.unmatchedNumbers?.length ? (
                    <div className="small" style={{ color: 'var(--warn)', marginTop: 4 }} title="結論裡的數字要能在引用的原文段落裡找到">
                      數字核對：原文段落裡找不到 {c.unmatchedNumbers.join('、')}，請對照原文確認
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          );
        })}
        <p className="small muted" style={{ marginBottom: 0 }}>
          「引文已比對」只代表引文確實存在於原文，不代表它支持結論，請人工確認。
        </p>
      </Fold>

      {answer.measurements.length > 0 && (
        <Fold id="ev.numbers" defaultOpen title={`數值（${answer.measurements.length}）`}>
          <table className="meas">
            <thead><tr><th>數值</th><th>單位</th><th>基準</th><th>條件</th><th>出處</th></tr></thead>
            <tbody>
              {answer.measurements.map((m) => (
                <tr key={m.id}>
                  <td>{m.value ?? '—'}</td><td>{m.unit ?? '—'}</td><td>{m.baseline ?? <span className="muted">缺</span>}</td>
                  <td>{m.conditions ?? <span className="muted">缺</span>}</td>
                  <td>{m.evidenceId ? <span className="ref" onClick={() => goto(m.evidenceId!)}>E{evIndex.get(m.evidenceId)}</span> : <span className="badge bad">無出處</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small muted" style={{ marginBottom: 0 }}>找數字的完成標準：數值、單位、基準、條件、出處齊全。缺欄位請回原文確認。</p>
        </Fold>
      )}

      <Fold id="ev.evidence" title={`原文證據（${answer.evidence.length}）`} open={evOpen} onOpenChange={setEvOpen}>
        {answer.evidence.length === 0 && <div className="small muted">沒有找到可引用的段落。</div>}
        {answer.evidence.map((e, i) => (
          <EvidenceCard
            key={e.id}
            e={e}
            index={i + 1}
            chunk={chunks?.[i] ?? undefined}
            paper={papers?.[i] ?? undefined}
            active={active === e.id}
            refEl={(el) => { if (el) refs.current.set(e.id, el); }}
          />
        ))}
      </Fold>

      {(answer.gaps.length > 0 || answer.limitations.length > 0) && (
        <Fold id="ev.gaps" title={`缺口與限制（${answer.gaps.length + answer.limitations.length}）`}>
          <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
            {answer.gaps.map((g, i) => <li key={'g' + i}>{g}</li>)}
            {answer.limitations.map((g, i) => <li key={'l' + i} className="muted">{g}</li>)}
          </ul>
        </Fold>
      )}
    </>
  );
}

export default function EvidencePanel({ questionId, onClose }: { questionId: string; onClose: () => void }) {
  const toast = useToast();
  const q = useLiveQuery(() => db.questions.get(questionId), [questionId]);
  const answers = useLiveQuery(() => db.answers.where('questionId').equals(questionId).sortBy('createdAt'), [questionId]);
  const [viewId, setViewId] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [autoOpen, setAutoOpen] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setViewId(null);
    setSearchOpen(false);
  }, [questionId]);
  useEffect(() => {
    if (q) {
      setText(q.text);
      setNotes(q.userNotes);
      if (!q.text) setTimeout(() => textRef.current?.focus(), 50);
    }
  }, [q?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!q) return null;
  const answer = answers?.find((a) => a.id === (viewId ?? q.latestAnswerId));

  // 證據太少：通過原文比對的段落少於 2 段，或大部分結論證據不足
  const verifiedCount = answer?.evidence.filter((e) => e.verification === 'verified_quote').length ?? 0;
  const weak = !!answer && (verifiedCount < 2 || answer.claims.filter((c) => c.status === 'insufficient_evidence').length * 2 > answer.claims.length);

  const edit = (label: string, patch: Partial<Question>, key?: string) => undoable(q.projectId, label, () => updateQuestion(q.id, patch), key);
  const saveText = () => text !== q.text && edit('修改文字', { text });
  const saveNotes = () => notes !== q.userNotes && edit('修改筆記', { userNotes: notes });

  const togglePurpose = (p: Purpose) => {
    const has = q.purposes.some((t) => t.purpose === p);
    // 手動調整後，這張卡的所有標籤都視為使用者確認，AI 不再覆寫
    const next = has ? q.purposes.filter((t) => t.purpose !== p) : [...q.purposes, { purpose: p, source: 'user' as const }];
    edit('修改研究目的', { purposes: next.map((t) => ({ purpose: t.purpose, source: 'user' as const })) });
  };

  const analyze = async () => {
    await saveText();
    if (!text.trim()) return toast('請先輸入問題', true);
    setBusy(true);
    try {
      const a = await analyzeQuestion(getActiveProvider(), q.id);
      setViewId(null);
      const bad = a.claims.filter((c) => c.status !== 'ok').length;
      toast(`完成：${a.evidence.length} 段證據${bad ? `，${bad} 項結論待查核／證據不足` : ''}`);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="section">
        <h3><span className="grow">問題便利貼</span>
          <button className="btn ghost small" onClick={onClose}>關閉</button>
        </h3>
        <textarea
          ref={textRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={saveText}
          placeholder="一張便利貼一個問題，例如：VFA/鹼度比的警戒門檻是多少？"
          style={{ fontSize: 15, fontWeight: 500 }}
        />
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn primary" onClick={analyze} disabled={busy}>
            {busy ? '檢索中…' : q.latestAnswerId ? '重新檢索並回答' : '池內二次檢索並回答'}
          </button>
          <button className={'btn small' + (searchOpen ? ' on' : '')} onClick={() => setSearchOpen((v) => !v)} disabled={!text.trim()}
            title="文獻池裡沒有能回答這個問題的文獻時，用這張便利貼的問題另外搜尋，把找到的文獻加進文獻池">
            🔎 補檢索
          </button>
          <button className="btn ghost small danger" onClick={() => {
            if (window.confirm('刪除這張便利貼及其所有答案？（可以在白板上按 ↶ 復原）')) { undoable(q.projectId, '刪除便利貼', () => deleteQuestion(q.id)); onClose(); }
          }}>刪除</button>
        </div>
        {q.keywords.length > 0 && (
          <div className="small muted" style={{ marginTop: 8 }}>檢索關鍵字：{q.keywords.join(', ')}</div>
        )}
        {q.origin && (
          <div className="small muted" style={{ marginTop: 8 }}>
            🧭 AI 提出的{ORIGIN_LABEL[q.origin.by]}{q.origin.role ? `（${REVIEWER_BY_ID[q.origin.role].label}）` : ''}{q.origin.isMock ? '（MOCK）' : ''}：{q.origin.why || '—'}
          </div>
        )}
        <div className="explore-row" role="radiogroup" aria-label="探索狀態">
          <span className="small muted">探索狀態</span>
          {EXPLORE_ORDER.map((st) => (
            <button key={st} role="radio" aria-checked={(q.explore ?? 'open') === st}
              className={'chip explore-chip ' + EXPLORE[st].cls + ((q.explore ?? 'open') === st ? ' on' : '')}
              title={EXPLORE[st].desc} onClick={() => edit('修改探索狀態', { explore: st })}>
              {EXPLORE[st].icon} {EXPLORE[st].label}
            </button>
          ))}
        </div>
      </div>

      <Fold id="ev.meta" title={<>顏色與研究目的 <span className="muted" style={{ fontWeight: 600 }}>· {q.purposes.length ? q.purposes.map((t) => PURPOSES.find((p) => p.id === t.purpose)!.label).join('、') : '未設定'}</span></>}
        extra={<span className="fold-dot" style={{ background: q.color ?? '#2b5fae' }} />}>
        <div className="small muted" style={{ margin: '0 0 6px' }}>便利貼顏色</div>
        <NoteSwatches value={q.color} onChange={(c) => edit('換顏色', { color: c }, 'color:' + q.id)} />
        <div className="small muted" style={{ margin: '12px 0 6px' }}>研究目的（可多選；虛線＝AI 建議，點選即確認為手動）</div>
        <div className="row" style={{ gap: 6 }}>
          {PURPOSES.map((p) => {
            const tag = q.purposes.find((t) => t.purpose === p.id);
            return (
              <button key={p.id} className={`chip p-${p.id}` + (tag ? ' on' : '')} title={`${p.hint}｜讀：${p.read}｜完成標準：${p.done}`} onClick={() => togglePurpose(p.id)}
                style={tag?.source === 'ai' ? { borderStyle: 'dashed', background: 'var(--sunken)', color: 'var(--text)' } : undefined}>
                {p.label}{tag?.source === 'ai' && <span className="src">AI{tag.isMock ? '·MOCK' : ''}</span>}
              </button>
            );
          })}
        </div>
        {q.purposes.length > 0 && (
          <div className="small muted" style={{ marginTop: 8 }}>
            完成標準：{q.purposes.map((t) => PURPOSES.find((p) => p.id === t.purpose)!.done).join('；')}
          </div>
        )}
      </Fold>

      {weak && !searchOpen && (
        <div className="section">
          <div className="weak-hint">
            <div><strong>文獻池裡的證據不太夠回答這個問題</strong>（{verifiedCount} 段原文證據）。可以用這張便利貼的問題另外搜尋，把找到的文獻補進文獻池。</div>
            <button className="btn small primary" onClick={() => setSearchOpen(true)}>🔎 為這張便利貼補檢索</button>
          </div>
        </div>
      )}
      {searchOpen && (
        <div className="section">
          <NoteSearch q={q} onClose={() => setSearchOpen(false)} onAnswered={() => setViewId(null)} />
        </div>
      )}

      {q.importCheck && <ImportCheckView check={q.importCheck} />}

      {answers && answers.length > 1 && (
        <div className="section">
          <label className="field" style={{ margin: 0 }}>
            <span>答案版本（舊版不會被改寫）</span>
            <select value={answer?.id} onChange={(e) => setViewId(e.target.value)}>
              {[...answers].reverse().map((a, i) => (
                <option key={a.id} value={a.id}>
                  v{answers.length - i} · {new Date(a.createdAt).toLocaleString()} · 池 v{a.poolVersion}{a.isMock ? ' · MOCK' : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {answer && <AnswerView answer={answer} />}

      {answer && answer.id === q.latestAnswerId && <FollowUps q={q} />}

      <ReviewPanel q={q} />

      <div className="section row" style={{ justifyContent: 'space-between' }}>
        <span className="small muted grow">想讓 AI 從這張往下自動追幾層？</span>
        <button className="btn small" onClick={() => setAutoOpen(true)}>🤖 從這張開始自動研究</button>
      </div>
      {autoOpen && <AutoResearchDialog projectId={q.projectId} startIds={[q.id]} onClose={() => setAutoOpen(false)} />}

      <Fold id="ev.review" defaultOpen title={`我的理解與審核 · ${REVIEW.find((r) => r.id === q.reviewStatus)?.label ?? ''}`}>
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={saveNotes} placeholder="用自己的話寫下結論、疑問、要回原文確認的地方…" />
        <label className="field" style={{ marginTop: 8 }}>
          <span>人工審核狀態</span>
          <select value={q.reviewStatus} onChange={(e) => edit('修改審核狀態', { reviewStatus: e.target.value as Question['reviewStatus'] })}>
            {REVIEW.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
          </select>
        </label>
      </Fold>
    </>
  );
}

/** 根據答案建議追問：選了才加到白板，並從這張便利貼連線過去 */
function FollowUps({ q }: { q: Question }) {
  const toast = useToast();
  const provider = getActiveProvider();
  const [busy, setBusy] = useState(false);
  const cached = q.followUps?.answerId === q.latestAnswerId ? q.followUps : null;
  const children = useLiveQuery(() => db.questions.where('projectId').equals(q.projectId).filter((x) => x.origin?.parentId === q.id).toArray(), [q.id]);
  const added = new Set(children?.map((c) => c.text));

  const ask = async (force = false) => {
    setBusy(true);
    try {
      await suggestFollowUps(provider, q.id, force);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  const add = async (i: number) => {
    const s = cached!.items[i];
    await undoable(q.projectId, '加入追問', () => addFollowUp(q.id, s));
    toast('已加到白板，從這張便利貼連了一條線過去');
  };

  return (
    <Fold id="ev.followups" defaultOpen title={`💡 下一步可以問什麼${cached ? `（${cached.items.length}）` : ''}`}
      extra={cached?.isMock ? <MockBadge title="Mock provider 用模板產生" /> : undefined}>
      {!cached ? (
        <>
          <div className="small muted" style={{ marginBottom: 8 }}>
            依這個答案裡還不清楚、證據不足或值得深入的地方，請 AI 提出 2–3 個追問，讓問題從廣泛逐步收斂到可以驗證的具體問題。用 1 次 AI 呼叫。
          </div>
          <button className="btn small" onClick={() => ask()} disabled={busy}>{busy ? '思考中…' : '建議追問'}{provider.isMock ? '（MOCK）' : ''}</button>
        </>
      ) : (
        <>
          {cached.items.map((s, i) => {
            const done = added.has(s.text);
            return (
              <div key={i} className="followup">
                <div className="grow">
                  <div>
                    <span className={`ptag p-${s.purpose}`} style={{ marginRight: 6 }}>{PURPOSES.find((p) => p.id === s.purpose)?.label}</span>
                    {s.text}
                  </div>
                  {s.why && <div className="small muted">💭 {s.why}</div>}
                </div>
                <button className="btn small" onClick={() => add(i)} disabled={done}>{done ? '已加入' : '＋ 加到白板'}</button>
              </div>
            );
          })}
          <div className="row" style={{ marginTop: 6 }}>
            <span className="small muted grow">追問是 AI 的建議，不是結論；選了才會加到白板。</span>
            <button className="btn ghost small" onClick={() => ask(true)} disabled={busy}>{busy ? '思考中…' : '換一批'}</button>
          </div>
        </>
      )}
    </Fold>
  );
}
