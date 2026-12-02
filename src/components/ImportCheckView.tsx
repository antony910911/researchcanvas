import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { db } from '../db/db';
import type { ClaimVerdict, ImportCheck, ImportedRef, Paper, RefStatus } from '../domain/types';
import { useOpenPaper } from './PaperViewer';

export const REF_STATUS: Record<RefStatus, { label: string; cls: string }> = {
  pending: { label: '尚未核實', cls: '' },
  verified: { label: '已找到・書目一致', cls: 'ok' },
  mismatch: { label: '已找到・書目不一致', cls: 'warn' },
  not_found: { label: '找不到・可能虛構', cls: 'bad' },
  unverifiable: { label: '資訊不足・無法核實', cls: '' },
  error: { label: '查詢失敗', cls: 'bad' },
};

export const VERDICT: Record<ClaimVerdict, { label: string; cls: string; desc: string }> = {
  pending: { label: '尚未核實', cls: '', desc: '' },
  passage_full_text: { label: '全文中找到相關段落', cls: 'ok', desc: '已在開放全文中找到談同一件事的段落；是否真的支持，請看 AI 判斷或閱讀後自行判斷。' },
  passage_abstract: { label: '僅摘要核實', cls: 'warn', desc: '只有摘要可讀，在摘要中找到相關段落；細節（條件、數值）需回全文確認。' },
  no_passage: { label: '原文未見相關段落', cls: 'warn', desc: '引用的文獻存在，但在可讀到的原文中找不到相關段落。不代表主張錯，但目前沒有證據。' },
  contradicted: { label: '原文與主張相反', cls: 'bad', desc: 'AI 判斷引用文獻的原文與 ChatGPT 的說法相反。請開啟原文確認。' },
  refs_not_found: { label: '引用文獻找不到', cls: 'bad', desc: '這句話引用的文獻在資料庫中找不到（可能虛構），主張沒有可查證的來源。' },
  no_citation: { label: 'ChatGPT 未提供出處', cls: '', desc: 'ChatGPT 沒有為這句話（或整段回答）提供任何文獻。' },
};

const JUDGE = {
  supports: { label: '支持', cls: 'ok' },
  partial: { label: '部分支持', cls: 'warn' },
  contradicts: { label: '相反', cls: 'bad' },
  unrelated: { label: '無關', cls: '' },
} as const;

export function importSummary(check: ImportCheck) {
  const c: Record<RefStatus, number> = { pending: 0, verified: 0, mismatch: 0, not_found: 0, unverifiable: 0, error: 0 };
  check.refs.forEach((r) => c[r.status]++);
  return c;
}

function RefRow({ r, index, paper }: { r: ImportedRef; index: number; paper?: Paper }) {
  const openPaper = useOpenPaper();
  const st = REF_STATUS[r.status];
  return (
    <div className="ev">
      <div className="row" style={{ gap: 4 }}>
        <strong>R{index}</strong>
        <span className={'badge ' + st.cls}>{st.label}</span>
        {r.foundIn && <span className="badge">{r.foundIn === 'pubmed' ? 'PubMed' : r.foundIn === 'europepmc' ? 'Europe PMC' : 'Crossref'}</span>}
        {paper && (
          <button className="btn ghost small" style={{ marginLeft: 'auto' }} onClick={() => openPaper({ paperId: paper.id })}>開啟原文</button>
        )}
      </div>
      <div style={{ marginTop: 4 }}><span className="muted">ChatGPT 寫：</span>{r.raw}</div>
      {paper && <div style={{ marginTop: 2 }}><span className="muted">資料庫：</span>{paper.title}（{paper.year ?? '—'}）</div>}
      {r.diffs.map((d, i) => <div key={i} className="small" style={{ color: 'var(--warn)', marginTop: 2 }}>• {d}</div>)}
      <div className="small muted" style={{ marginTop: 2 }}>{r.note}</div>
    </div>
  );
}

export default function ImportCheckView({ check }: { check: ImportCheck }) {
  const openPaper = useOpenPaper();
  const [showRaw, setShowRaw] = useState(false);
  const paperIds = check.refs.map((r) => r.paperId).filter((x): x is string => !!x);
  const papers = useLiveQuery(async () => {
    const list = await db.papers.bulkGet(paperIds);
    return new Map(list.filter((p): p is Paper => !!p).map((p) => [p.id, p]));
  }, [paperIds.join(',')]);
  const sum = importSummary(check);
  const refIndex = new Map(check.refs.map((r, i) => [r.id, i + 1]));

  return (
    <>
      <div className="section">
        <h3><span className="grow">ChatGPT 回答核實</span><span className="badge">規則拆分</span></h3>
        <div className="row small" style={{ gap: 4, marginBottom: 8 }}>
          <span>引用 {check.refs.length} 筆：</span>
          {(['verified', 'mismatch', 'not_found', 'unverifiable', 'error'] as RefStatus[]).filter((k) => sum[k]).map((k) => (
            <span key={k} className={'badge ' + REF_STATUS[k].cls}>{REF_STATUS[k].label} {sum[k]}</span>
          ))}
        </div>
        <button className="btn ghost small" onClick={() => setShowRaw((v) => !v)}>{showRaw ? '收合' : '顯示'} ChatGPT 原始回答</button>
        {showRaw && <div className="paper-abstract" style={{ whiteSpace: 'pre-wrap' }}>{check.answerText}</div>}
      </div>

      <div className="section">
        <h3>主張逐條核實（{check.claims.length}）</h3>
        {check.claims.length === 0 && <div className="small muted">沒有拆出可核實的主張。</div>}
        {check.claims.map((c) => {
          const v = VERDICT[c.verdict];
          const paper = c.evidence ? papers?.get(c.evidence.paperId) : undefined;
          return (
            <div key={c.id} className="claim kind-ai_inference">
              <div className="claim-head">
                <span className={'badge ' + v.cls} title={v.desc}>{v.label}</span>
                {c.refIds.map((id) => <span key={id} className="ref">R{refIndex.get(id)}</span>)}
                {c.scope === 'answer' && <span className="small muted">（句中未標出處，以整段回答所列文獻比對）</span>}
              </div>
              <div><span className="muted small">ChatGPT：</span>{c.text}</div>
              {c.judgement && (
                <div className="small" style={{ marginTop: 4 }}>
                  {c.judgement.error ? (
                    <span style={{ color: 'var(--bad)' }}>AI 判斷失敗（以下僅為字面比對）：{c.judgement.error}</span>
                  ) : (
                    <>
                      <span className={'badge ' + JUDGE[c.judgement.verdict!].cls}>AI 判斷：{JUDGE[c.judgement.verdict!].label}</span>{' '}
                      {c.judgement.rationale}
                      <span className="muted">（{c.judgement.model}，需人工確認{c.judgement.quoteReplaced ? '；模型引文未逐字存在於原文，已改列字面最相關的句子' : ''}）</span>
                    </>
                  )}
                </div>
              )}
              {c.evidence && (
                <div className="ev" style={{ marginTop: 6 }}>
                  <div className="row" style={{ gap: 4 }}>
                    <span className="badge">{c.evidence.textScope === 'full_text' ? '全文' : '僅摘要'}</span>
                    <span className="badge">字面相關度 {Math.round(c.matchScore * 100)}%</span>
                    <button className="btn ghost small" style={{ marginLeft: 'auto' }}
                      onClick={() => openPaper({ paperId: c.evidence!.paperId, chunkId: c.evidence!.chunkId, highlight: c.evidence!.quoteStart !== undefined ? { start: c.evidence!.quoteStart, end: c.evidence!.quoteEnd! } : undefined })}>
                      開啟原文
                    </button>
                  </div>
                  <div style={{ marginTop: 4 }}><mark>{c.evidence.quote}</mark></div>
                  {paper && <div className="small muted" style={{ marginTop: 2 }}>{paper.title}</div>}
                </div>
              )}
            </div>
          );
        })}
        <p className="small muted" style={{ marginBottom: 0 }}>
          「找到相關段落」只代表原文在談同一件事；「AI 判斷」是模型的意見，也可能出錯。請開啟原文確認後，在下方填寫審核狀態。
        </p>
      </div>

      <div className="section">
        <h3>引用文獻（{check.refs.length}）</h3>
        {check.refs.length === 0 && <div className="small muted">ChatGPT 沒有提供任何引用。</div>}
        {check.refs.map((r, i) => <RefRow key={r.id} r={r} index={i + 1} paper={r.paperId ? papers?.get(r.paperId) : undefined} />)}
      </div>
    </>
  );
}
