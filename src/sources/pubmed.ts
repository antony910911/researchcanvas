// PubMed（NCBI E-utilities）：esearch 取 PMID → efetch 取書目與摘要
// https://www.ncbi.nlm.nih.gov/books/NBK25501/
import type { SearchFilters } from '../domain/types';
import { getJson, getText, type FetchOptions } from './http';
import { getSourceSettings } from './settings';
import type { LiteratureSource, SearchQuery, SourceResult } from './types';
import { searchTotals } from './stats';
import { child, children, clean, parseXml, textOf } from './xml';

const BASE = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';

function commonParams(): string {
  const s = getSourceSettings();
  const p = new URLSearchParams({ tool: 'research-canvas' });
  if (s.ncbiApiKey) p.set('api_key', s.ncbiApiKey);
  if (s.ncbiEmail) p.set('email', s.ncbiEmail);
  return p.toString();
}

/** 將篩選條件轉成 PubMed 查詢語法 */
export function buildPubmedTerm(query: string, f: SearchFilters): string {
  let term = query.trim() ? `(${query.trim()})` : '';
  if (f.studyTypes.includes('review')) term += ' AND review[pt]';
  const ex = f.exclude.split(/[,，;；]+/).map((x) => x.trim()).filter(Boolean);
  if (ex.length) term += ` NOT (${ex.map((x) => (x.includes(' ') ? `"${x}"` : x)).join(' OR ')})`;
  return term;
}

/** 解析 efetch 回傳的 PubmedArticleSet */
export function parsePubmedXml(xml: string): SourceResult[] {
  const doc = parseXml(xml);
  const out: SourceResult[] = [];
  Array.from(doc.getElementsByTagName('PubmedArticle')).forEach((art, rank) => {
    const mc = child(art, 'MedlineCitation');
    const article = mc && child(mc, 'Article');
    if (!mc || !article) return;
    const pmid = textOf(child(mc, 'PMID'));
    const ids: Record<string, string> = {};
    // 只取本文的識別碼：PubmedData > ArticleIdList（ReferenceList 內也有 ArticleId，屬於被引文獻，不可混用）
    const pd = child(art, 'PubmedData');
    const idList = pd && child(pd, 'ArticleIdList');
    if (idList) for (const a of children(idList, 'ArticleId')) ids[a.getAttribute('IdType') ?? ''] = textOf(a);
    const elocDoi = Array.from(article.getElementsByTagName('ELocationID')).find((e) => e.getAttribute('EIdType') === 'doi');
    const doi = ids.doi || textOf(elocDoi) || null;
    const journal = article.getElementsByTagName('Journal')[0];
    const pubDate = journal?.getElementsByTagName('PubDate')[0];
    const yearText = textOf(pubDate?.getElementsByTagName('Year')[0]) || textOf(pubDate?.getElementsByTagName('MedlineDate')[0]).slice(0, 4);
    const authors = Array.from(article.getElementsByTagName('Author')).map((a) => {
      const coll = textOf(child(a, 'CollectiveName'));
      return coll || clean(`${textOf(child(a, 'LastName'))} ${textOf(child(a, 'Initials'))}`);
    }).filter(Boolean);

    // 摘要：保留結構化標籤（BACKGROUND/METHODS…）在段首，章節一律記為 abstract
    const abs = article.getElementsByTagName('Abstract')[0];
    const parts = abs ? children(abs, 'AbstractText') : [];
    const chunks = parts
      .map((p, i) => {
        const label = p.getAttribute('Label');
        const body = textOf(p);
        return { text: label ? `${label}: ${body}` : body, i };
      })
      .filter((c) => c.text)
      .map((c, i) => ({ section: 'abstract' as const, ordinal: i, text: c.text, page: null, xmlParagraphId: `pubmed-${pmid}-abs${c.i}`, textHash: '' }));

    out.push({
      score: 1000 - rank,
      paper: {
        source: 'pubmed',
        externalIds: { pmid: pmid || null, pmcid: ids.pmc || null, doi },
        title: textOf(child(article, 'ArticleTitle')).replace(/\.$/, ''),
        authors,
        journal: textOf(journal && child(journal, 'Title')) || textOf(journal && child(journal, 'ISOAbbreviation')),
        year: /^\d{4}$/.test(yearText) ? Number(yearText) : null,
        abstract: chunks.map((c) => c.text).join(' '),
        fullTextStatus: chunks.length ? 'abstract_only' : 'none',
        isMock: false,
      },
      chunks,
    });
  });
  return out;
}

/** 一次最多取 200 篇（網址長度與 NCBI 建議），多的分批 */
export async function fetchPubmedByIds(pmids: string[], opts?: FetchOptions): Promise<SourceResult[]> {
  const out: SourceResult[] = [];
  for (let i = 0; i < pmids.length; i += 200) {
    const batch = pmids.slice(i, i + 200);
    const xml = await getText(`${BASE}/efetch.fcgi?db=pubmed&retmode=xml&id=${batch.join(',')}&${commonParams()}`, opts);
    out.push(...parsePubmedXml(xml));
  }
  return out;
}

export const pubmedSource: LiteratureSource = {
  id: 'pubmed',
  label: 'PubMed（NCBI E-utilities）',
  isMock: false,
  available: true,
  async search(q: SearchQuery): Promise<SourceResult[]> {
    const term = buildPubmedTerm(q.booleanQuery, q.filters);
    const p = new URLSearchParams({ db: 'pubmed', term, retmode: 'json', retmax: String(q.limit ?? 25), sort: 'relevance' });
    if (q.filters.yearFrom || q.filters.yearTo) {
      p.set('datetype', 'pdat');
      p.set('mindate', String(q.filters.yearFrom ?? 1800));
      p.set('maxdate', String(q.filters.yearTo ?? 3000));
    }
    const res = await getJson<{ esearchresult: { idlist: string[]; count: string; ERROR?: string } }>(
      `${BASE}/esearch.fcgi?${p}&${commonParams()}`,
    );
    if (res.esearchresult.ERROR) throw new Error('PubMed 查詢錯誤：' + res.esearchresult.ERROR);
    searchTotals.pubmed = Number(res.esearchresult.count) || 0;
    const ids = res.esearchresult.idlist;
    const results = await fetchPubmedByIds(ids);
    // efetch 不保證順序：依 esearch 的相關性排序
    const order = new Map(ids.map((id, i) => [id, i]));
    return results
      .map((r) => ({ ...r, score: 1000 - (order.get(r.paper.externalIds.pmid ?? '') ?? 999) }))
      .sort((a, b) => b.score - a.score);
  },
};
