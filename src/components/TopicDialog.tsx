import { useState } from 'react';
import { getActiveProvider } from '../ai/registry';
import type { ExtractKeywordsOutput } from '../ai/types';
import { db } from '../db/db';
import { addToPool, updateProject } from '../db/repo';
import type { Paper, Project, SearchFilters } from '../domain/types';
import { runSearch, suggestQuery } from '../services/searchService';
import { SOURCES } from '../sources/mockSource';
import { PaperRow } from './PoolPanel';
import { Dialog, MockBadge, useToast } from './ui';

const STUDY_TYPES = [
  { id: 'review', label: '綜述' },
  { id: 'experimental', label: '實驗' },
  { id: 'modeling', label: '建模' },
];

const splitList = (s: string) => s.split(/[,，;；\n]+/).map((x) => x.trim()).filter(Boolean);

export default function TopicDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const toast = useToast();
  const provider = getActiveProvider();
  const [text, setText] = useState(project.topic);
  const [kw, setKw] = useState<ExtractKeywordsOutput | null>(null);
  const [kwMock, setKwMock] = useState(false);
  const [filters, setFilters] = useState<SearchFilters>({ yearFrom: null, yearTo: null, studyTypes: [], include: '', exclude: '' });
  const [sourceId, setSourceId] = useState('mock');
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
      const { paperIds } = await runSearch(source, project.id, text, kw, filters);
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
    toast(`已加入文獻池 v${v}（${picked.size} 篇）`);
    onClose();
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
            <span className="small muted" style={{ marginRight: 'auto' }}>已選 {picked.size} / {results.length}</span>
            <button className="btn" onClick={() => setResults(null)}>返回修改檢索式</button>
            <button className="btn primary" disabled={picked.size === 0} onClick={addSelected}>選入文獻池</button>
          </>
        ) : (
          <button className="btn primary" disabled={!kw || busy} onClick={search}>
            搜尋{source.isMock ? '（MOCK 文獻庫）' : ''}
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
                  {STUDY_TYPES.map((t) => {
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
              <label className="field"><span>資料庫</span>
                <select value={sourceId} onChange={(e) => setSourceId(e.target.value)}>
                  {SOURCES.map((s) => (
                    <option key={s.id} value={s.id} disabled={!s.available}>
                      {s.label}{s.available ? '' : '（M1 串接）'}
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
