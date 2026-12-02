import { useLiveQuery } from 'dexie-react-hooks';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { db } from '../db/db';
import type { Chunk, Section } from '../domain/types';
import { fetchFullTextForPaper } from '../services/fulltextService';
import { espacenetUrl, patentNumber } from '../sources/epo';
import { FULLTEXT_LABEL } from './PoolPanel';
import { Dialog, MockBadge, useToast } from './ui';

export const SECTION_LABEL: Record<Section, string> = {
  abstract: '摘要', introduction: '前言', methods: '方法', results: '結果', discussion: '討論',
  limitations: '限制／未來工作', supplementary: '補充資料', claims: '請求項', other: '其他',
};

interface Target { paperId: string; chunkId?: string; highlight?: { start: number; end: number } }
const Ctx = createContext<(t: Target) => void>(() => {});
export const useOpenPaper = () => useContext(Ctx);

export function PaperViewerProvider({ children }: { children: React.ReactNode }) {
  const [target, setTarget] = useState<Target | null>(null);
  return (
    <Ctx.Provider value={setTarget}>
      {children}
      {target && <PaperViewer target={target} onClose={() => setTarget(null)} />}
    </Ctx.Provider>
  );
}

export function externalLinks(ids: { pmid: string | null; pmcid: string | null; doi: string | null }, isMock: boolean) {
  if (isMock) return [];
  const links: { label: string; href: string }[] = [];
  if (ids.pmid) links.push({ label: 'PubMed', href: `https://pubmed.ncbi.nlm.nih.gov/${ids.pmid}/` });
  if (ids.pmcid) links.push({ label: 'Europe PMC 全文', href: `https://europepmc.org/article/PMC/${ids.pmcid.replace(/^PMC/, '')}` });
  if (ids.doi) links.push({ label: '期刊頁面（DOI）', href: `https://doi.org/${ids.doi}` });
  return links;
}

function PaperViewer({ target, onClose }: { target: Target; onClose: () => void }) {
  const toast = useToast();
  const paper = useLiveQuery(() => db.papers.get(target.paperId), [target.paperId]);
  const chunks = useLiveQuery(() => db.chunks.where('paperId').equals(target.paperId).sortBy('ordinal'), [target.paperId]);
  const focusRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (chunks && target.chunkId) setTimeout(() => focusRef.current?.scrollIntoView({ block: 'center' }), 50);
  }, [chunks, target.chunkId]);

  if (!paper) return null;
  const ft = FULLTEXT_LABEL[paper.fullTextStatus];
  const groups: { section: Section; items: Chunk[] }[] = [];
  for (const c of chunks ?? []) {
    const last = groups[groups.length - 1];
    if (last && last.section === c.section) last.items.push(c);
    else groups.push({ section: c.section, items: [c] });
  }

  const getFull = async () => {
    setBusy(true);
    try {
      const r = await fetchFullTextForPaper(paper.id);
      toast(r.note, r.status !== 'full_text');
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title="原文" onClose={onClose}>
      <div className="stack">
        <div style={{ fontWeight: 600, fontSize: 15 }}>{paper.title}</div>
        <div className="small muted">
          {paper.patent
            ? <>{paper.journal} · 公開日 {paper.patent.pubDate ?? '—'}{paper.patent.inventors.length > 0 && <> · 發明人：{paper.patent.inventors.slice(0, 6).join('、')}{paper.patent.inventors.length > 6 ? ' 等' : ''}</>}</>
            : <>{paper.authors.slice(0, 6).join(', ')}{paper.authors.length > 6 ? ' et al.' : ''} · {paper.journal} · {paper.year ?? '—'}</>}
        </div>
        <div className="row" style={{ gap: 4 }}>
          <span className={'badge ' + ft.cls}>{ft.text}</span>
          {paper.isMock && <MockBadge title="虛構文獻" />}
          {paper.patent && <a className="badge patent" href={espacenetUrl(paper.patent)} target="_blank" rel="noreferrer">在 Espacenet 開啟 {patentNumber(paper.patent)}</a>}
          {paper.externalIds.pmid && <span className="badge">PMID {paper.externalIds.pmid}</span>}
          {paper.externalIds.pmcid && <span className="badge">{paper.externalIds.pmcid}</span>}
          {paper.externalIds.doi && <span className="badge">DOI {paper.externalIds.doi}</span>}
        </div>
        <div className="row small">
          {externalLinks(paper.externalIds, paper.isMock).map((l) => (
            <a key={l.href} href={l.href} target="_blank" rel="noreferrer noopener">{l.label} ↗</a>
          ))}
          {!paper.isMock && paper.fullTextStatus !== 'full_text' && (
            <button className="btn small" onClick={getFull} disabled={busy}>{busy ? '取得中…' : '嘗試取得開放全文'}</button>
          )}
        </div>
        {paper.fullTextNote && <div className="small muted">{paper.fullTextNote}</div>}
        {paper.fullTextStatus !== 'full_text' && (
          <div className="small" style={{ color: 'var(--warn)' }}>目前只有摘要：據此產生的結論只能視為「摘要層級」證據，細節需回原文確認。</div>
        )}
      </div>
      <div style={{ marginTop: 14 }}>
        {groups.map((g, gi) => (
          <div key={gi} style={{ marginBottom: 12 }}>
            <div className="group-title">{SECTION_LABEL[g.section]}</div>
            {g.items.map((c) => {
              const focused = c.id === target.chunkId;
              const h = focused ? target.highlight : undefined;
              return (
                <div key={c.id} ref={focused ? focusRef : undefined} className="small"
                  style={{ padding: '6px 8px', marginBottom: 4, borderRadius: 4, background: focused ? 'var(--surface-2)' : undefined, border: focused ? '1px solid var(--border-strong)' : '1px solid transparent' }}>
                  {h ? <>{c.text.slice(0, h.start)}<mark>{c.text.slice(h.start, h.end)}</mark>{c.text.slice(h.end)}</> : c.text}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </Dialog>
  );
}
