import Dexie, { type EntityTable } from 'dexie';
import type {
  Answer,
  ChatImport,
  Chunk,
  Edge,
  ModelRun,
  Paper,
  PoolEntry,
  Project,
  Question,
  SearchRun,
} from '../domain/types';

export class ResearchDB extends Dexie {
  projects!: EntityTable<Project, 'id'>;
  searchRuns!: EntityTable<SearchRun, 'id'>;
  papers!: EntityTable<Paper, 'id'>;
  chunks!: EntityTable<Chunk, 'id'>;
  poolEntries!: EntityTable<PoolEntry, 'id'>;
  questions!: EntityTable<Question, 'id'>;
  answers!: EntityTable<Answer, 'id'>;
  edges!: EntityTable<Edge, 'id'>;
  modelRuns!: EntityTable<ModelRun, 'id'>;
  imports!: EntityTable<ChatImport, 'id'>;

  constructor(name = 'research-canvas') {
    super(name);
    this.version(1).stores({
      projects: 'id, updatedAt',
      searchRuns: 'id, projectId',
      papers: 'id, source, externalIds.pmid, externalIds.doi',
      chunks: 'id, paperId',
      poolEntries: 'id, projectId, [projectId+poolVersion], [projectId+paperId]',
      questions: 'id, projectId',
      answers: 'id, questionId',
      edges: 'id, projectId',
      modelRuns: 'id, projectId, at',
    });
    // v2（M1.5）：ChatGPT 對話匯入
    this.version(2).stores({ imports: 'id, projectId' });
  }
}

export let db = new ResearchDB();

/** 測試用：替換資料庫實例 */
export function useDatabase(instance: ResearchDB) {
  db = instance;
}
