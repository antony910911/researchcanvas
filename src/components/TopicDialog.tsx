import { useState } from 'react';
import { getActiveProvider } from '../ai/registry';
import type { ExtractKeywordsOutput } from '../ai/types';
import { db } from '../db/db';
import { addToPool, updateProject } from '../db/repo';
import type { Paper, Project, SearchFilters } from '../domain/types';
import { runSearch, suggestQuery } from '../services/searchService';
import { SOURCES } from '../sources';
import { PaperRow } from './PoolPanel';
import { Dialog, MockBadge, useToast } from './ui';

const STUDY_TYPES = [
  { id: 'review', label: '只看綜述', real: true },
  { id: 'experimental', label: '實驗', real: false },
  { id: 'modeling', label: '建模', real: false },
];

const splitList = (s: string) => s.split(/[,，;；\n]+/).map((x) => x.trim()).filter(Boolean);

export default function TopicDialog({ project, onClose, onAdded }: { project: Project; onClose: () => void; onAdded?: (paperIds: string[]) => void }) {
  const toast = useToast();
  const provider = getActiveProvider();
  const [text, setText] = useState(project.topic);
  const [kw, setKw] = useState<ExtractKeywordsOutput | null>(null);
  const [kwMock, setKwMock] = useState(false);
  const [filters, setFilters] = useState<SearchFilters>({ yearFrom: null, yearTo: null, studyTypes: [], include: '', exclude: '' });
  const [sourceId, setSourceId] = useState('pubmed+europepmc');
  const [limit, setLimit] = useState(25);
  const [totalsText, setTotalsText] = useState('');
  const [results, setResults] = useState<Paper[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const source = SOURCES.find((s) => s.id === sourceId)!;

  const extract = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      const res = await suggestQuery(provider, project.id, text);
      setKw(res.data);
      setKwMock(res.isMock);
      if (!project.topic) await updateProject(project.id, { topic: text });
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const search = async () => {
    if (!kw) return;
    setBusy(true);
    try {
      const t0 = Date.now();
      const { paperIds, note, totals } = await runSearch(source, project.id, text, kw, filters, limit);
      const secs = ((Date.now() - t0) / 1000).toFixed(1);
      const tot = [
        totals.pubmed !== null && `PubMed ${totals.pubmed.toLocaleString()} 篇`,
        totals.europepmc !== null && `Europe PMC ${totals.europepmc.toLocaleString()} 篇`,
        totals.openalex !== null && `OpenAlex ${totals.openalex.toLocaleString()} 篇`,
        totals.epo !== null && `EPO ${totals.epo.toLocaleString()} 件專利`,
      ].filter(Boolean).join('、');
      setTotalsText(tot ? `資料庫裡符合的總數：${tot}；依相關性合併去重後取前 ${limit} 篇，實際得到 ${paperIds.length} 篇` : '');
      toast(`取回 ${paperIds.length} 篇（${secs} 秒）${note ? '。' + note : ''}`);
      const papers = (await db.papers.bulkGet(paperIds)).filter((p): p is Paper => !!p);
      setResults(papers);
      setPicked(new Set(papers.map((p) => p.id)));
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const addSelected = async () => {
    const v = await addToPool(project.id, [...picked]);
    toast(`已加入文獻池 v${v}（${picked.size} 篇）${source.isMock ? '' : '，正在取得開放全文…'}`);
    onClose();
    if (!source.isMock) onAdded?.([...picked]);
  };

  const listField = (key: 'concepts' | 'synonyms' | 'mesh', label: string) => (
    <label className="field">
      <span>{label}（以逗號分隔，可編輯）</span>
      <input
        type="text"
        value={kw![key].join(', ')}
        onChange={(e) => setKw({ ...kw!, [key]: splitList(e.target.value) })}
      />
    </label>
  );

  return (
    <Dialog
      title="主題與檢索"
      onClose={onClose}
      footer={
        results ? (
          <>
            <span className="small muted" style={{ marginRight: 'auto' }}>
              已選 {picked.size} / {results.length}
              <button className="btn ghost small" onClick={() => setPicked(picked.size === results.length ? new Set() : new Set(results.map((p) => p.id)))}>
                {picked.size === results.length ? '全不選' : '全選'}
              </button>
            </span>
            <button className="btn" onClick={() => setResults(null)}>返回修改檢索式</button>
            <button className="btn primary" disabled={picked.size === 0} onClick={addSelected}>選入文獻池</button>
          </>
        ) : (
          <button className="btn primary" disabled={!kw || busy} onClick={search}>
            {busy ? '搜尋中…' : `搜尋${source.isMock ? '（MOCK 文獻庫）' : ''}`}
          </button>
        )
      }
    >
      {!results && (
        <div className="stack">
          <label className="field">
            <span>1. 用自然語言描述研究問題（中文或英文）</span>
            <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="例如：如何用 AI 推估厭氧醱酵的揮發性脂肪酸？" />
          </label>
          <div className="row">
            <button className="btn" onClick={extract} disabled={busy || !text.trim()}>萃取關鍵字與檢索式</button>
            {provider.isMock && <span className="small muted">目前使用 Mock：以字典規則萃取，非真實 AI</span>}
          </div>

          {kw && (
            <div className="stack" style={{ marginTop: 12 }}>
              <div className="row small" style={{ gap: 6 }}>
                <strong>2. 確認檢索範圍</strong>
                {kwMock && <MockBadge title="由 Mock 規則產生" />}
              </div>
              <div className="small muted">
                檢索式會直接送到資料庫。目前關鍵字由 Mock 字典產生，中文詞若沒對應到會被略過，請檢查並補上英文關鍵字。
              </div>
              {listField('concepts', '核心概念（英文）')}
              {listField('synonyms', '同義詞')}
              {listField('mesh', 'MeSH（適用時）')}
              <label className="field">
                <span>布林檢索式（將送到資料庫）</span>
                <textarea value={kw.booleanQuery} onChange={(e) => setKw({ ...kw, booleanQuery: e.target.value })} style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12 }} />
              </label>
              <div className="grid2">
                <label className="field"><span>年份起</span>
                  <input type="number" value={filters.yearFrom ?? ''} onChange={(e) => setFilters({ ...filters, yearFrom: e.target.value ? Number(e.target.value) : null })} />
                </label>
                <label className="field"><span>年份迄</span>
                  <input type="number" value={filters.yearTo ?? ''} onChange={(e) => setFilters({ ...filters, yearTo: e.target.value ? Number(e.target.value) : null })} />
                </label>
              </div>
              <div className="field">
                <span className="small muted">研究類型（不選 = 全部）</span>
                <div className="row" style={{ marginTop: 4 }}>
                  {STUDY_TYPES.filter((t) => source.isMock || t.real).map((t) => {
                    const on = filters.studyTypes.includes(t.id);
                    return (
                      <button key={t.id} className={'chip' + (on ? ' on' : '')} onClick={() => setFilters({ ...filters, studyTypes: on ? filters.studyTypes.filter((x) => x !== t.id) : [...filters.studyTypes, t.id] })}>
                        {t.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <label className="field"><span>排除詞（逗號分隔）</span>
                <input type="text" value={filters.exclude} onChange={(e) => setFilters({ ...filters, exclude: e.target.value })} />
              </label>
              <label className="field" title="合併去重後總共最多幾篇（不是每個資料庫各幾篇）。數量越多，搜尋、取全文和之後的 AI 比對都越久"><span>最多取幾篇（合計）</span>
                <select value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
                  {[10, 25, 50, 100, 200, 500, 1000].map((n) => <option key={n} value={n}>{n}{n >= 200 ? '（較慢）' : ''}</option>)}
                </select>
              </label>
              <label className="field"><span>資料庫</span>
                <select value={sourceId} onChange={(e) => setSourceId(e.target.value)}>
                  {SOURCES.map((s) => (
                    <option key={s.id} value={s.id} disabled={!s.available}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
        </div>
      )}

      {results && (
        <div>
          {totalsText && <div className="howto" style={{ marginBottom: 8 }}>{totalsText}。符合的總數比得到的多時，可以回上一步調高「最多取幾篇」。</div>}
          <div className="small muted" style={{ marginBottom: 6 }}>點標題可展開摘要。請先篩掉不相關的文獻再選入文獻池。</div>
          {results.length === 0 && <div className="muted">沒有結果。試著減少概念或放寬篩選。</div>}
          {results.map((p) => (
            <div key={p.id} className="result">
              <input
                type="checkbox"
                checked={picked.has(p.id)}
                onChange={(e) => {
                  const n = new Set(picked);
                  if (e.target.checked) n.add(p.id); else n.delete(p.id);
                  setPicked(n);
                }}
              />
              <div style={{ flex: 1 }}><PaperRow paper={p} /></div>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}
