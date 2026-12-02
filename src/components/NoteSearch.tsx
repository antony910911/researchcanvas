// 為單一便利貼補檢索：用這張便利貼的問題組檢索式，到 PubMed／Europe PMC 找文獻，
// 勾選後加入「同一個」文獻池（不另外建池），再取全文、重新回答這張便利貼。
import { useState } from 'react';
import { getActiveProvider } from '../ai/registry';
import type { ExtractKeywordsOutput } from '../ai/types';
import { db } from '../db/db';
import { addToPool, poolPaperIds, updateQuestion } from '../db/repo';
import type { Paper, Question } from '../domain/types';
import { fetchFullTextForPool } from '../services/fulltextService';
import { analyzeQuestion } from '../services/questionService';
import { runSearch, suggestQuery } from '../services/searchService';
import { combinedSource } from '../sources';
import { PaperRow } from './PoolPanel';
import { MockBadge, useToast } from './ui';

const NO_FILTERS = { yearFrom: null, yearTo: null, studyTypes: [], include: '', exclude: '' };

export default function NoteSearch({ q, onClose, onAnswered }: { q: Question; onClose: () => void; onAnswered: () => void }) {
  const toast = useToast();
  const provider = getActiveProvider();
  const cached = q.noteSearch?.for === q.text ? q.noteSearch : null;
  const [query, setQuery] = useState(cached?.booleanQuery ?? '');
  const [kw, setKw] = useState<ExtractKeywordsOutput | null>(cached ? { concepts: cached.concepts, synonyms: cached.synonyms, mesh: [], booleanQuery: cached.booleanQuery } : null);
  const [limit, setLimit] = useState(10);
  const [results, setResults] = useState<(Paper & { inPool: boolean })[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [step, setStep] = useState<string | null>(null);

  /** 用這張便利貼的問題請 AI 組檢索式（同一段文字只問一次，之後沿用） */
  const makeQuery = async () => {
    setStep('組檢索式…');
    try {
      // 附上專案主題當背景，避免縮寫被誤解（例如 VFA）
      const topic = (await db.projects.get(q.projectId))?.topic?.trim();
      const res = await suggestQuery(provider, q.projectId, topic ? `${q.text}\n（這是研究主題「${topic}」底下的子問題）` : q.text);
      setKw(res.data);
      setQuery(res.data.booleanQuery);
      await updateQuestion(q.id, { noteSearch: { for: q.text, booleanQuery: res.data.booleanQuery, concepts: res.data.concepts, synonyms: res.data.synonyms } });
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setStep(null);
    }
  };

  const search = async () => {
    if (!query.trim()) return;
    setStep('搜尋 PubMed／Europe PMC…');
    try {
      const project = await db.projects.get(q.projectId);
      const inPool = new Set(project ? await poolPaperIds(project.id, project.currentPoolVersion) : []);
      const k = { ...(kw ?? { concepts: [], synonyms: [], mesh: [] }), booleanQuery: query };
      const { paperIds, note } = await runSearch(combinedSource, q.projectId, `［便利貼］${q.text}`, k, NO_FILTERS, limit);
      const papers = (await db.papers.bulkGet(paperIds)).filter((p): p is Paper => !!p).map((p) => ({ ...p, inPool: inPool.has(p.id) }));
      setResults(papers);
      setPicked(new Set()); // 預設不勾，看過標題摘要再選，避免不相關的文獻混進文獻池
      if (note) toast(note);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setStep(null);
    }
  };

  /** 加入文獻池 → 取這幾篇的開放全文 → 重新回答這張便利貼 */
  const addAndAnswer = async (only?: string[]) => {
    const ids = only ?? [...picked];
    try {
      setStep(`加入文獻池（${ids.length} 篇）…`);
      const v = await addToPool(q.projectId, ids);
      setStep('取開放全文…');
      await fetchFullTextForPool(q.projectId, v, (d, t) => setStep(`取開放全文 ${d}/${t}…`), ids);
      setStep('重新檢索並回答…');
      const a = await analyzeQuestion(provider, q.id);
      toast(`已加入 ${ids.length} 篇；新答案有 ${a.evidence.filter((e) => e.verification === 'verified_quote').length} 段原文證據`);
      onAnswered();
      onClose();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setStep(null);
    }
  };

  const fresh = results?.filter((p) => !p.inPool).length ?? 0;

  return (
    <div className="note-search">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <strong className="small">🔎 為這張便利貼補檢索</strong>
        <button className="btn ghost small" onClick={onClose} disabled={!!step}>收起</button>
      </div>
      <div className="small muted" style={{ margin: '4px 0 8px' }}>
        用這張便利貼的問題去 PubMed／Europe PMC 找文獻。勾選的文獻會加入這個專案的文獻池，其他便利貼也能用。
      </div>

      {!kw && !query ? (
        <button className="btn small primary" onClick={makeQuery} disabled={!!step || !q.text.trim()}>
          {step ?? '用這個問題組檢索式'}{provider.isMock ? '（MOCK）' : ''}
        </button>
      ) : (
        <>
          <label className="field" style={{ marginBottom: 6 }}>
            <span>布林檢索式（可以直接改）{kw && provider.isMock && <MockBadge title="由 Mock 規則產生" />}</span>
            <textarea value={query} onChange={(e) => setQuery(e.target.value)} style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12, minHeight: 56 }} />
          </label>
          <div className="row">
            <select value={limit} onChange={(e) => setLimit(Number(e.target.value))} style={{ width: 'auto' }} aria-label="最多取幾篇">
              {[10, 15, 25, 50].map((n) => <option key={n} value={n}>最多 {n} 篇</option>)}
            </select>
            <button className="btn small primary" onClick={search} disabled={!!step || !query.trim()}>{step && !results ? step : '搜尋'}</button>
          </div>
        </>
      )}

      {results && (
        <div style={{ marginTop: 10 }}>
          <div className="small muted">找到 {results.length} 篇，其中 {fresh} 篇還不在文獻池。可以一鍵全部加入，或點標題看摘要、只勾相關的再加入。</div>
          <div className="note-search-results">
            {results.map((p) => (
              <div key={p.id} className="result">
                <input type="checkbox" checked={picked.has(p.id)} disabled={p.inPool}
                  onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(p.id); else n.delete(p.id); return n; })} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <PaperRow paper={p} viewer={false} action={p.inPool ? <span className="badge ok">已在文獻池</span> : undefined} />
                </div>
              </div>
            ))}
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn small primary" onClick={() => addAndAnswer(results.filter((p) => !p.inPool).map((p) => p.id))} disabled={!!step || fresh === 0}
              title="不用一篇篇勾，把這次找到、還不在文獻池的文獻全部加入">
              {step ?? `全部加入（${fresh} 篇）並重新回答`}
            </button>
            <button className="btn small" onClick={() => addAndAnswer()} disabled={!!step || picked.size === 0}>
              {`只加入勾選的 ${picked.size} 篇`}
            </button>
            <button className="btn ghost small" onClick={() => setResults(null)} disabled={!!step}>改檢索式</button>
          </div>
        </div>
      )}
    </div>
  );
}
