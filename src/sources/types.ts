import type { Chunk, FullTextStatus, Paper, SearchFilters, SourceId } from '../domain/types';

export interface SearchQuery {
  booleanQuery: string;
  terms: string[];
  filters: SearchFilters;
  limit?: number;
}

/** 搜尋結果：尚未寫入資料庫的文獻與段落 */
export interface SourceResult {
  paper: Omit<Paper, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>;
  chunks: Omit<Chunk, 'id' | 'paperId'>[];
  score: number;
}

export interface LiteratureSource {
  id: SourceId;
  label: string;
  isMock: boolean;
  /** M0 只有 mock 可用；PubMed / Europe PMC 於 M1 實作 */
  available: boolean;
  search(query: SearchQuery): Promise<SourceResult[]>;
}

export type { FullTextStatus };
