// OpenAlex（免費、不需帳號）：涵蓋所有學科約 2.5 億筆文獻，包含很多 PubMed 沒收錄的工程、環境、能源期刊。
// 回應快（通常 1 秒內），有摘要（以倒排索引提供）、DOI、PMID、PMCID 與開放取用狀態。
// https://docs.openalex.org/api-entities/works/search-works
import type { SearchFilters } from '../domain/types';
import { getJson, HttpError, MIN_INTERVAL } from './http';
import { getSourceSettings } from './settings';
import { searchTotals } from './stats';
import type { LiteratureSource, SearchQuery, SourceResult } from './types';
import { stripTags } from './xml';

MIN_INTERVAL['api.openalex.org'] = 110; // 官方上限 10 次/秒
const BASE = 'https://api.openalex.org/works';
const PER_PAGE = 200;

export const OPENALEX_QUOTA_MSG = (hasKey: boolean) =>
  hasKey
    ? 'OpenAlex 今天的免費額度用完了（台灣時間早上 8 點重置）'
    : 'OpenAlex 今天的免費額度用完了：沒有 API key 時同一個網路大家共用很少的額度。到「設定 → 文獻資料庫」填免費的 OpenAlex API key 就好';

export interface OpenAlexWork {
  id: string;
  doi?: string | null;
  title?: string | null;
  display_name?: string | null;
  publication_year?: number | null;
  ids?: { pmid?: string; pmcid?: string; doi?: string };
  authorships?: { author?: { display_name?: string } }[];
  primary_location?: { source?: { display_name?: string } | null } | null;
  abstract_inverted_index?: Record<string, number[]> | null;
  type?: string;
}

/** 倒排索引 → 摘要原文 */
export function invertedToText(inv: Record<string, number[]> | null | undefined): string {
  if (!inv) return '';
  const words: string[] = [];
  for (const [w, pos] of Object.entries(inv)) for (const p of pos) words[p] = w;
  return words.filter((w) => w !== undefined).join(' ').replace(/\s+/g, ' ').trim();
}

const tail = (u: string | null | undefined) => (u ? u.replace(/\/+$/, '').split('/').pop() ?? null : null);

/** PubMed 語法轉成 OpenAlex 的布林檢索：去掉 [tiab]、[MeSH] 等欄位標籤，其餘（AND／OR／NOT、引號）OpenAlex 也看得懂 */
export function buildOpenAlexSearch(booleanQuery: string, f: SearchFilters): string {
  let q = booleanQuery.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
  const ex = f.exclude.split(/[,，;；]+/).map((x) => x.trim()).filter(Boolean);
  if (ex.length) q = `(${q}) NOT (${ex.map((x) => (x.includes(' ') ? `"${x}"` : x)).join(' OR ')})`;
  return q;
}

export function buildOpenAlexFilter(q: SearchQuery): string {
  const parts = [`title_and_abstract.search:${buildOpenAlexSearch(q.booleanQuery, q.filters)}`];
  const { yearFrom, yearTo } = q.filters;
  if (yearFrom || yearTo) parts.push(`publication_year:${yearFrom ?? ''}-${yearTo ?? ''}`);
  if (q.filters.studyTypes.includes('review')) parts.push('type:review');
  return parts.join(',');
}

export function workToResult(w: OpenAlexWork, rank: number): SourceResult {
  const abs = invertedToText(w.abstract_inverted_index);
  const pmid = tail(w.ids?.pmid);
  const pmcNum = tail(w.ids?.pmcid);
  const doi = (w.doi ?? w.ids?.doi ?? '').replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').toLowerCase() || null;
  const key = tail(w.id) ?? String(rank);
  return {
    score: 1000 - rank,
    paper: {
      source: 'openalex',
      externalIds: { pmid, pmcid: pmcNum ? (pmcNum.startsWith('PMC') ? pmcNum : `PMC${pmcNum}`) : null, doi },
      title: stripTags(w.title ?? w.display_name ?? '').replace(/\s+/g, ' ').replace(/\s+([.,;:])/g, '$1').trim().replace(/\.$/, ''),
      authors: (w.authorships ?? []).map((a) => a.author?.display_name ?? '').filter(Boolean),
      journal: w.primary_location?.source?.display_name ?? '',
      year: w.publication_year ?? null,
      abstract: abs,
      fullTextStatus: abs ? 'abstract_only' : 'none',
      isMock: false,
    },
    chunks: abs ? [{ section: 'abstract', ordinal: 0, text: abs, page: null, xmlParagraphId: `openalex-${key}-abs`, textHash: '' }] : [],
  };
}

export const openAlexSource: LiteratureSource = {
  id: 'openalex',
  label: 'OpenAlex（跨學科，含工程與環境期刊）',
  isMock: false,
  available: true,
  async search(q: SearchQuery): Promise<SourceResult[]> {
    const limit = Math.min(q.limit ?? 25, 1000);
    const filter = buildOpenAlexFilter(q);
    const select = 'id,doi,title,display_name,publication_year,ids,authorships,primary_location,abstract_inverted_index,type';
    const out: OpenAlexWork[] = [];
    for (let page = 1; out.length < limit; page++) {
      const p = new URLSearchParams({ filter, per_page: String(Math.min(PER_PAGE, limit)), page: String(page), select });
      const key = getSourceSettings().openAlexApiKey.trim();
      if (key) p.set('api_key', key);
      let res: { meta: { count: number }; results: OpenAlexWork[] };
      try {
        // 額度用完（429）時重試也沒用，直接說明
        res = await getJson(`${BASE}?${p}`, { timeoutMs: 20000, retryDelay: (e) => (e.status === 429 ? -1 : null) });
      } catch (e) {
        if (e instanceof HttpError && e.status === 429) throw new Error(OPENALEX_QUOTA_MSG(!!key));
        throw e;
      }
      if (page === 1) searchTotals.openalex = res.meta.count;
      out.push(...res.results);
      if (res.results.length < Number(p.get('per_page'))) break;
    }
    return out.slice(0, limit).filter((w) => w.title || w.display_name).map((w, i) => workToResult(w, i));
  },
};
