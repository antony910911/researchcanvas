// Crossref REST（免費）：只用來確認 DOI／標題是否真的存在。涵蓋所有學科，可補 PubMed 沒收錄的工程期刊。
// https://api.crossref.org/swagger-ui/index.html
import { getJson, HttpError, MIN_INTERVAL } from './http';
import type { SourceResult } from './types';
import { stripTags } from './xml';

MIN_INTERVAL['api.crossref.org'] = 150;
const BASE = 'https://api.crossref.org/works';

export interface CrossrefWork {
  DOI: string;
  title?: string[];
  author?: { family?: string; given?: string; name?: string }[];
  issued?: { 'date-parts'?: (number | null)[][] };
  'container-title'?: string[];
  abstract?: string;
  type?: string;
}

export function crossrefToResult(w: CrossrefWork): SourceResult {
  const abs = w.abstract ? stripTags(w.abstract.replace(/<jats:title>[^<]*<\/jats:title>/gi, ' ')) : '';
  const year = w.issued?.['date-parts']?.[0]?.[0] ?? null;
  return {
    score: 0,
    paper: {
      source: 'crossref',
      externalIds: { pmid: null, pmcid: null, doi: w.DOI.toLowerCase() },
      title: stripTags(w.title?.[0] ?? '').replace(/\.$/, ''),
      authors: (w.author ?? []).map((a) => a.name ?? [a.family, a.given?.split(/\s+/).map((g) => g[0]).join('')].filter(Boolean).join(' ')),
      journal: w['container-title']?.[0] ?? '',
      year: typeof year === 'number' ? year : null,
      abstract: abs,
      fullTextStatus: abs ? 'abstract_only' : 'none',
      isMock: false,
    },
    chunks: abs ? [{ section: 'abstract', ordinal: 0, text: abs, page: null, xmlParagraphId: `crossref-${w.DOI}`, textHash: '' }] : [],
  };
}

export async function crossrefByDoi(doi: string): Promise<CrossrefWork | null> {
  try {
    const res = await getJson<{ message: CrossrefWork }>(`${BASE}/${encodeURIComponent(doi)}`);
    return res.message;
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return null;
    throw e;
  }
}

export async function crossrefByBibliographic(query: string, rows = 3): Promise<CrossrefWork[]> {
  const p = new URLSearchParams({ 'query.bibliographic': query, rows: String(rows), select: 'DOI,title,author,issued,container-title,abstract,type' });
  const res = await getJson<{ message: { items: CrossrefWork[] } }>(`${BASE}?${p}`);
  return res.message.items ?? [];
}
