// 核實引用的文獻是否存在（不使用 AI，直接查資料庫）。
import { lookupEpmc, recordToResult } from '../sources/europepmc';
import { crossrefByBibliographic, crossrefByDoi, crossrefToResult } from '../sources/crossref';
import { normTitle } from '../sources/normTitle';
import { fetchPubmedByIds } from '../sources/pubmed';
import type { SourceResult } from '../sources/types';
import type { ParsedRef } from './citations';

import type { RefStatus } from '../domain/types';

export interface RefCheck {
  status: RefStatus;
  foundIn: 'pubmed' | 'europepmc' | 'crossref' | null;
  result: SourceResult | null;
  diffs: string[];
  note: string;
}

export const TITLE_MATCH = 0.9;

/** 標題相似度：正規化後的 Levenshtein 比例（0–1） */
export function titleSimilarity(a: string, b: string): number {
  const x = normTitle(a);
  const y = normTitle(b);
  if (!x.length || !y.length) return 0;
  if (x === y) return 1;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[y.length] / Math.max(x.length, y.length);
}

const surname = (a: string) => normTitle(a.split(/[\s,]+/)[0] ?? '');

/** 比對 ChatGPT 寫的書目與資料庫紀錄，列出差異 */
export function compareRef(ref: ParsedRef, r: SourceResult): string[] {
  const diffs: string[] = [];
  if (ref.title) {
    const sim = titleSimilarity(ref.title, r.paper.title);
    if (sim < TITLE_MATCH) diffs.push(`標題不同（相似度 ${Math.round(sim * 100)}%）：ChatGPT 寫「${ref.title}」，資料庫為「${r.paper.title}」`);
  }
  if (ref.year && r.paper.year && Math.abs(ref.year - r.paper.year) >= 1) {
    diffs.push(`年份不同：ChatGPT 寫 ${ref.year}，資料庫為 ${r.paper.year}`);
  }
  if (ref.firstAuthor && r.paper.authors.length) {
    const first = surname(r.paper.authors[0]);
    if (first && normTitle(ref.firstAuthor) !== first) diffs.push(`第一作者不同：ChatGPT 寫 ${ref.firstAuthor}，資料庫為 ${r.paper.authors[0]}`);
  }
  return diffs;
}

const done = (status: RefStatus, note: string, foundIn: RefCheck['foundIn'] = null, result: SourceResult | null = null, diffs: string[] = []): RefCheck => ({
  status, foundIn, result, diffs, note,
});

function judge(ref: ParsedRef, r: SourceResult, foundIn: NonNullable<RefCheck['foundIn']>, how: string): RefCheck {
  const diffs = compareRef(ref, r);
  return diffs.length
    ? done('mismatch', `${how}找到文獻，但書目與 ChatGPT 所寫不一致`, foundIn, r, diffs)
    : done('verified', `${how}找到文獻，書目一致`, foundIn, r);
}

function bestByTitle(title: string, candidates: SourceResult[]): SourceResult | null {
  let best: SourceResult | null = null;
  let score = 0;
  for (const c of candidates) {
    const s = titleSimilarity(title, c.paper.title);
    if (s > score) [best, score] = [c, s];
  }
  return score >= TITLE_MATCH ? best : null;
}

export async function verifyReference(ref: ParsedRef): Promise<RefCheck> {
  try {
    if (ref.pmid) {
      const [r] = await fetchPubmedByIds([ref.pmid]);
      return r ? judge(ref, r, 'pubmed', `以 PMID ${ref.pmid} 在 PubMed `) : done('not_found', `PubMed 沒有 PMID ${ref.pmid}，可能是虛構的識別碼`);
    }
    if (ref.pmcid) {
      const [rec] = await lookupEpmc({ pmcid: ref.pmcid });
      return rec ? judge(ref, recordToResult(rec, 0), 'europepmc', `以 ${ref.pmcid} 在 Europe PMC `) : done('not_found', `Europe PMC 沒有 ${ref.pmcid}，可能是虛構的識別碼`);
    }
    if (ref.doi) {
      const [rec] = await lookupEpmc({ doi: ref.doi });
      if (rec) return judge(ref, recordToResult(rec, 0), 'europepmc', `以 DOI 在 Europe PMC `);
      const w = await crossrefByDoi(ref.doi);
      if (w) return judge(ref, crossrefToResult(w), 'crossref', `以 DOI 在 Crossref `);
      return done('not_found', `DOI ${ref.doi} 在 Crossref 與 Europe PMC 都不存在，可能是虛構的`);
    }
    if (ref.title) {
      const recs = await lookupEpmc({ title: ref.title });
      const hit = bestByTitle(ref.title, recs.map(recordToResult));
      if (hit) return judge(ref, hit, 'europepmc', '以標題在 Europe PMC ');
      const q = [ref.title, ref.firstAuthor, ref.year].filter(Boolean).join(' ');
      const works = await crossrefByBibliographic(q);
      const hit2 = bestByTitle(ref.title, works.map(crossrefToResult));
      if (hit2) return judge(ref, hit2, 'crossref', '以標題在 Crossref ');
      return done('not_found', '以標題在 Europe PMC 與 Crossref 都找不到相符的文獻（相似度 < 90%），可能是虛構或標題有誤');
    }
    return done('unverifiable', '只有作者與年份等片段資訊，無法核實；請向 ChatGPT 要完整書目或 DOI');
  } catch (e) {
    return done('error', '查詢失敗：' + (e as Error).message);
  }
}
