import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { db } from '../db/db';
import { poolPaperIds, removeFromPool, setPoolLocked } from '../db/repo';
import type { FullTextStatus, Paper, Project, Question } from '../domain/types';
import { useOpenPaper } from './PaperViewer';
import { MockBadge, useToast } from './ui';

export const FULLTEXT_LABEL: Record<FullTextStatus, { text: string; cls: string }> = {
  full_text: { text: '全文', cls: 'ok' },
  abstract_only: { text: '僅摘要', cls: 'warn' },
  none: { text: '無全文', cls: 'bad' },
  parse_failed: { text: '解析失敗', cls: 'bad' },
};

const SOURCE_LABEL: Record<string, string> = { pubmed: 'PubMed', europepmc: 'Europe PMC', mock: 'MOCK 庫', pdf: 'PDF' };

export function PaperRow({ paper, action, viewer = true, children }: { paper: Paper; action?: React.ReactNode; viewer?: boolean; children?: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const openPaper = useOpenPaper();
  const ft = FULLTEXT_LABEL[paper.fullTextStatus];
  return (
    <div className="paper">
      <div className="paper-title" onClick={() => setOpen((v) => !v)}>{paper.title}</div>
      <div className="paper-meta row" style={{ gap: 4, marginTop: 2 }}>
        <span>{paper.authors.slice(0, 2).join(', ')}{paper.authors.length > 2 ? ' et al.' : ''} · {paper.year ?? '—'}</span>
        <span className={'badge ' + ft.cls}>{ft.text}</span>
        {paper.isMock && <MockBadge title="虛構文獻，僅供測試介面" />}
        {!paper.isMock && <span className="badge">{SOURCE_LABEL[paper.source] ?? paper.source}</span>}
        {paper.externalIds.pmid && <span className="badge">PMID {paper.externalIds.pmid}</span>}
        {viewer && <button className="btn ghost small" onClick={() => openPaper({ paperId: paper.id })}>原文</button>}
        {action}
      </div>
      {children}
      {open && (
        <div className="paper-abstract">
          <div className="small muted" style={{ marginBottom: 4 }}>{paper.journal}</div>
          {paper.abstract || <span className="muted">（無摘要）</span>}
          {paper.fullTextNote && <div className="small muted" style={{ marginTop: 6 }}>{paper.fullTextNote}</div>}
        </div>
      )}
    </div>
  );
}

/** 文獻 → 用到它的便利貼（看每張便利貼最新答案裡，通過原文比對的證據） */
function useUsedIn(projectId: string) {
  return useLiveQuery(async () => {
    const qs = await db.questions.where('projectId').equals(projectId).toArray();
    const answers = await db.answers.bulkGet(qs.map((q) => q.latestAnswerId ?? ''));
    const map = new Map<string, Question[]>();
    qs.forEach((q, i) => {
      const a = answers[i];
      if (!a) return;
      for (const pid of new Set(a.evidence.filter((e) => e.verification === 'verified_quote').map((e) => e.paperId))) {
        map.set(pid, [...(map.get(pid) ?? []), q]);
      }
    });
    return map;
  }, [projectId]);
}

export default function PoolPanel({ project, onSelectNote, onOpenTopic, onDeleteProject, onFetchFullText, ftProgress }: {
  project: Project; onSelectNote: (id: string) => void; onOpenTopic: () => void; onDeleteProject: () => void; onFetchFullText: () => void; ftProgress: string | null;
}) {
  const toast = useToast();
  const v = project.currentPoolVersion;
  const papers = useLiveQuery(async () => {
    const ids = await poolPaperIds(project.id, v);
    return (await db.papers.bulkGet(ids)).filter((p): p is Paper => !!p);
  }, [project.id, v]);
  const usedIn = useUsedIn(project.id);
  const runs = useLiveQuery(() => db.searchRuns.where('projectId').equals(project.id).reverse().sortBy('ranAt'), [project.id]);

  const pending = papers?.filter((p) => !p.isMock && p.fullTextStatus !== 'full_text' && !p.fullTextCheckedAt).length ?? 0;
  const counts = papers?.reduce<Record<string, number>>((acc, p) => ((acc[p.fullTextStatus] = (acc[p.fullTextStatus] ?? 0) + 1), acc), {});

  return (
    <>
      <div className="section">
        <h3><span className="grow">文獻池</span>
          <span className={'badge ' + (project.poolLocked ? 'solid' : '')}>v{v}{project.poolLocked ? ' · 已鎖定' : ''}</span>
        </h3>
        {project.topic && <div className="small" style={{ marginBottom: 8 }}>{project.topic}</div>}
        <div className="row small muted" style={{ marginBottom: 8 }}>
          共 {papers?.length ?? 0} 篇
          {counts && Object.entries(counts).map(([k, n]) => (
            <span key={k}>· {FULLTEXT_LABEL[k as FullTextStatus].text} {n}</span>
          ))}
        </div>
        <div className="row">
          <button className="btn small" onClick={onOpenTopic}>搜尋與加入</button>
          <button
            className="btn small"
            onClick={() => setPoolLocked(project.id, !project.poolLocked)}
            title="鎖定後，答案會對應到固定的文獻池版本；再新增文獻會建立新版本"
          >
            {project.poolLocked ? '解除鎖定' : `鎖定 v${v}`}
          </button>
          {(pending > 0 || ftProgress) && (
            <button className="btn small" onClick={onFetchFullText} disabled={!!ftProgress} title="從 Europe PMC 取得開放取用全文">
              {ftProgress ?? `取得全文（${pending}）`}
            </button>
          )}
        </div>
      </div>

      <div className="section">
        {papers?.length === 0 && <div className="muted small">文獻池是空的。按「搜尋與加入」以自然語言建立檢索。</div>}
        {!!papers?.length && (
          <div className="howto" style={{ marginBottom: 8 }}>
            文獻不用手動分配給便利貼：按白板下方 <b>📚 對應文獻</b>，每張便利貼會自己在這個文獻池裡找相關段落並回答。
            被引用的文獻下方會列出用到它的便利貼。
          </div>
        )}
        {papers?.map((p) => (
          <PaperRow
            key={p.id}
            paper={p}
            action={
              !project.poolLocked && (
                <button
                  className="btn ghost small"
                  onClick={() => removeFromPool(project.id, p.id).catch((e) => toast(e.message, true))}
                  title="從目前版本移除"
                >
                  移除
                </button>
              )
            }
          >
            {usedIn?.get(p.id)?.length ? (
              <div className="used-in" title="這篇文獻被這些便利貼的答案引用（點一下跳到便利貼）">
                {usedIn.get(p.id)!.map((q) => (
                  <button key={q.id} className="note-chip" onClick={() => onSelectNote(q.id)}>
                    <i style={{ background: q.color ?? '#2b5fae' }} /><span>{q.text || '（空白問題）'}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </PaperRow>
        ))}
      </div>

      <div className="section">
        <h3>檢索紀錄</h3>
        {runs?.length === 0 && <div className="muted small">尚無</div>}
        {runs?.map((r) => (
          <div key={r.id} className="small" style={{ marginBottom: 10 }}>
            <div className="row" style={{ gap: 4 }}>
              <span className="badge">{r.source}</span>
              {r.isMock && <MockBadge />}
              <span className="muted">{new Date(r.ranAt).toLocaleString()}</span>
            </div>
            <div style={{ marginTop: 2 }}>{r.naturalLanguage}</div>
            <code className="muted" style={{ fontSize: 11, wordBreak: 'break-all' }}>{r.booleanQuery}</code>
            <div className="muted">→ {r.resultPaperIds.length} 篇結果</div>
          </div>
        ))}
      </div>

      <div className="section">
        <button className="btn small danger" onClick={onDeleteProject}>刪除此專案</button>
      </div>
    </>
  );
}
