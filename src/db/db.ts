import Dexie, { type EntityTable, type Transaction } from 'dexie';
import type { StoredEmbedding } from '../evidence/embeddings';
import type {
  Answer,
  ChatImport,
  Chunk,
  Edge,
  InsightCard,
  ModelRun,
  Paper,
  PoolEntry,
  Project,
  Question,
  SearchRun,
} from '../domain/types';

/** 需要跨裝置同步的資料表 */
export const SYNC_TABLES = [
  'projects', 'searchRuns', 'papers', 'chunks', 'poolEntries', 'questions', 'answers', 'edges', 'modelRuns', 'imports', 'cards',
] as const;
export type SyncTable = (typeof SYNC_TABLES)[number];

/** 本機刪除紀錄（墓碑），同步後清除 */
export interface Tombstone {
  key: string; // `${t}:${id}`
  t: SyncTable;
  id: string;
  mt: number;
}
export interface KV {
  k: string;
  v: unknown;
}

/** 標記「這個交易是在套用雲端資料」，不要再記為本機修改 */
export function markRemote(tx: Transaction) {
  (tx as unknown as { __remote?: boolean }).__remote = true;
}
const isRemote = (tx: Transaction) => !!(tx as unknown as { __remote?: boolean }).__remote;

/** 本機資料有變更時呼叫（同步模組用來排程上傳） */
let onLocalChange: () => void = () => {};
export function setLocalChangeListener(fn: () => void) {
  onLocalChange = fn;
}
/** 資料庫以外的本機修改（例如設定）也要觸發同步 */
export function notifyLocalChange() {
  onLocalChange();
}

/** 單調遞增的修改時間（同一毫秒內多次修改也能分先後） */
let lastMt = 0;
export function nextMt() {
  lastMt = Math.max(Date.now(), lastMt + 1);
  return lastMt;
}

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
  tombstones!: EntityTable<Tombstone, 'key'>;
  kv!: EntityTable<KV, 'k'>;
  /** 段落的語意向量（只存在這台裝置，不同步） */
  embeddings!: EntityTable<StoredEmbedding, 'key'>;
  /** 知識收斂產生的卡片 */
  cards!: EntityTable<InsightCard, 'id'>;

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
    // v3（同步）：每筆資料記錄最後修改時間 _mt；刪除留下墓碑
    this.version(3)
      .stores({
        projects: 'id, updatedAt, _mt',
        searchRuns: 'id, projectId, _mt',
        papers: 'id, source, externalIds.pmid, externalIds.doi, _mt',
        chunks: 'id, paperId, _mt',
        poolEntries: 'id, projectId, [projectId+poolVersion], [projectId+paperId], _mt',
        questions: 'id, projectId, _mt',
        answers: 'id, questionId, _mt',
        edges: 'id, projectId, _mt',
        modelRuns: 'id, projectId, at, _mt',
        imports: 'id, projectId, _mt',
        tombstones: 'key, mt',
        kv: 'k',
      })
      .upgrade(async (tx) => {
        for (const t of SYNC_TABLES) await tx.table(t).toCollection().modify((r: { _mt?: number }) => { r._mt = r._mt ?? nextMt(); });
      });
    // v4：語意向量快取
    this.version(4).stores({ embeddings: 'key' });
    // v5：知識收斂卡片
    this.version(5).stores({ cards: 'id, projectId, _mt' });
    this.trackChanges();
  }

  /** 以 Dexie hooks 記錄本機修改時間與刪除，供同步上傳 */
  private trackChanges() {
    for (const t of SYNC_TABLES) {
      const table = this.table(t);
      table.hook('creating', (_key, obj: { _mt?: number }, tx) => {
        if (isRemote(tx)) return;
        obj._mt = nextMt();
        onLocalChange();
      });
      table.hook('updating', (_mods, _key, _obj, tx) => {
        if (isRemote(tx)) return undefined;
        onLocalChange();
        return { _mt: nextMt() };
      });
      table.hook('deleting', (key, _obj, tx) => {
        if (isRemote(tx)) return;
        const stone: Tombstone = { key: `${t}:${String(key)}`, t, id: String(key), mt: nextMt() };
        // 墓碑表不在原交易範圍內，交易完成後另外寫入
        tx.on('complete', () => {
          this.tombstones.put(stone).catch(() => {});
          onLocalChange();
        });
      });
    }
  }
}

export let db = new ResearchDB();

/** 測試用：替換資料庫實例 */
export function useDatabase(instance: ResearchDB) {
  db = instance;
}
