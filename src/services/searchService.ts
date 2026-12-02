import type { AIProvider, ExtractKeywordsOutput } from '../ai/types';
import { validateKeywords } from '../ai/validate';
import type { ID, SearchFilters } from '../domain/types';
import { saveSearchRun, upsertSourceResults } from '../db/repo';
import type { LiteratureSource, SourceResult } from '../sources/types';
import { lastSearchNote } from '../sources';
import { resetSearchTotals, searchTotals } from '../sources/stats';
import { runAI } from './ai';

export async function suggestQuery(provider: AIProvider, projectId: ID, text: string) {
  return runAI<ExtractKeywordsOutput>(provider, projectId, {
    task: 'extract_keywords',
    input: { text },
    validate: validateKeywords,
  });
}

export async function runSearch(
  source: LiteratureSource,
  projectId: ID,
  naturalLanguage: string,
  kw: ExtractKeywordsOutput,
  filters: SearchFilters,
  limit = 25,
): Promise<{ results: SourceResult[]; paperIds: ID[]; note: string | null; totals: typeof searchTotals }> {
  const terms = [...kw.concepts, ...kw.synonyms];
  resetSearchTotals();
  const results = await source.search({ booleanQuery: kw.booleanQuery, terms, filters, limit });
  const paperIds = await upsertSourceResults(results);
  await saveSearchRun({
    projectId,
    naturalLanguage,
    keywords: { concepts: kw.concepts, synonyms: kw.synonyms, mesh: kw.mesh },
    booleanQuery: kw.booleanQuery,
    source: source.id,
    filters,
    resultPaperIds: paperIds,
    ranAt: Date.now(),
    isMock: source.isMock,
  });
  return { results, paperIds, note: source.id === 'pubmed+europepmc' ? lastSearchNote : null, totals: { ...searchTotals } };
}
