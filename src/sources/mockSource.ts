import { MOCK_CORPUS, MOCK_JOURNAL } from '../mock/corpus';
import type { LiteratureSource, SearchQuery, SourceResult } from './types';
import { termHits } from './text';

/** 模擬文獻庫：只搜尋 src/mock/corpus.ts 內的虛構文獻 */
export const mockSource: LiteratureSource = {
  id: 'mock',
  label: 'MOCK 文獻庫（虛構資料）',
  isMock: true,
  available: true,
  async search(q: SearchQuery): Promise<SourceResult[]> {
    const { filters } = q;
    const results: SourceResult[] = [];
    for (const seed of MOCK_CORPUS) {
      if (filters.yearFrom && seed.year < filters.yearFrom) continue;
      if (filters.yearTo && seed.year > filters.yearTo) continue;
      if (filters.studyTypes.length && !filters.studyTypes.includes(seed.studyType)) continue;
      const all = seed.title + ' ' + seed.chunks.map((c) => c.text).join(' ');
      if (filters.exclude.trim() && termHits(all, filters.exclude.split(/[,，\s]+/)) > 0) continue;
      const score = termHits(all, q.terms);
      if (score === 0) continue;
      results.push({
        score,
        paper: {
          source: 'mock',
          externalIds: { pmid: `MOCK-${seed.key}`, pmcid: null, doi: null },
          title: seed.title,
          authors: seed.authors,
          journal: MOCK_JOURNAL,
          year: seed.year,
          abstract: seed.chunks.find((c) => c.section === 'abstract')?.text ?? '',
          fullTextStatus: seed.fullText ? 'full_text' : 'abstract_only',
          isMock: true,
        },
        chunks: seed.chunks.map((c, i) => ({
          section: c.section,
          ordinal: i,
          text: c.text,
          page: null,
          xmlParagraphId: `mock-${seed.key}-p${i}`,
          textHash: '',
        })),
      });
    }
    results.sort((a, b) => b.score - a.score);
    return results.slice(0, q.limit ?? 50);
  },
};

const notYet = (id: 'pubmed' | 'europepmc', label: string): LiteratureSource => ({
  id,
  label,
  isMock: false,
  available: false,
  async search() {
    throw new Error(`${label} 尚未串接（規劃於 M1）`);
  },
});

export const SOURCES: LiteratureSource[] = [
  mockSource,
  notYet('pubmed', 'PubMed（NCBI E-utilities）'),
  notYet('europepmc', 'Europe PMC'),
];
