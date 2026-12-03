// 白板的復原／重做。
// 每個動作前後各拍一次「這個專案的便利貼、關聯、答案、專案本身」的快照，
// 只記下有變的那幾筆；復原時只把那幾筆改回去，不會蓋掉其他人（或同步進來）的修改。
import { useSyncExternalStore } from 'react';
import type { Answer, Edge, ID, InsightCard, Project, Question } from '../domain/types';
import { db } from './db';

type TableName = 'questions' | 'edges' | 'answers' | 'projects' | 'cards';
type Row = Question | Edge | Answer | Project | InsightCard;
interface Change {
  table: TableName;
  id: ID;
  before: Row | undefined;
  after: Row | undefined;
}
interface Entry {
  label: string;
  projectId: ID;
  changes: Change[];
  at: number;
  /** 同一個 key 在短時間內連續發生（例如拖顏色滑桿）會合併成一步 */
  key?: string;
}

const LIMIT = 100;
const MERGE_MS = 1200;
const undoStack = new Map<ID, Entry[]>();
const redoStack = new Map<ID, Entry[]>();
const listeners = new Set<() => void>();
let version = 0;
let running: Promise<unknown> = Promise.resolve();

const emit = () => {
  version++;
  listeners.forEach((l) => l());
};

/** 比對用：去掉同步欄位與時間戳，只看內容有沒有變 */
function sig(r: Row | undefined): string {
  if (!r) return '';
  const { _mt, updatedAt, ...rest } = r as Row & { _mt?: number; updatedAt?: number };
  void _mt;
  void updatedAt;
  return JSON.stringify(rest);
}

type Snap = Record<TableName, Map<ID, Row>>;

async function snapshot(projectId: ID): Promise<Snap> {
  const [questions, edges, project, cards] = await Promise.all([
    db.questions.where('projectId').equals(projectId).toArray(),
    db.edges.where('projectId').equals(projectId).toArray(),
    db.projects.get(projectId),
    db.cards.where('projectId').equals(projectId).toArray(),
  ]);
  const answers = questions.length ? await db.answers.where('questionId').anyOf(questions.map((q) => q.id)).toArray() : [];
  return {
    questions: new Map(questions.map((r) => [r.id, r])),
    edges: new Map(edges.map((r) => [r.id, r])),
    answers: new Map(answers.map((r) => [r.id, r])),
    projects: new Map(project ? [[project.id, project]] : []),
    cards: new Map(cards.map((r) => [r.id, r])),
  };
}

function diff(a: Snap, b: Snap): Change[] {
  const out: Change[] = [];
  for (const table of Object.keys(a) as TableName[]) {
    const ids = new Set([...a[table].keys(), ...b[table].keys()]);
    for (const id of ids) {
      const before = a[table].get(id);
      const after = b[table].get(id);
      if (sig(before) !== sig(after)) out.push({ table, id, before, after });
    }
  }
  return out;
}

async function apply(changes: Change[], dir: 'before' | 'after') {
  const tables = [...new Set(changes.map((c) => c.table))].map((t) => db[t]);
  await db.transaction('rw', tables, async () => {
    for (const c of changes) {
      const row = c[dir];
      const table = db[c.table] as unknown as { put(r: Row): Promise<unknown>; delete(id: ID): Promise<void> };
      if (row) await table.put({ ...row, updatedAt: Date.now() } as Row);
      else await table.delete(c.id);
    }
  });
  // 還原被刪掉的資料時，順便移除它的刪除墓碑（同步以較新的修改時間為準，這裡只是保持乾淨）
  const revived = changes.filter((c) => c[dir]).map((c) => `${c.table}:${c.id}`);
  if (revived.length) await db.tombstones.bulkDelete(revived).catch(() => {});
}

/** 一次只跑一個動作，避免快照互相交錯 */
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const p = running.then(fn, fn);
  running = p.catch(() => undefined);
  return p;
}

/**
 * 以可復原的方式執行一個白板動作。
 * @param key 相同 key 在 1.2 秒內連續發生時合併成一步（例如連續換顏色）
 */
export function undoable<T>(projectId: ID, label: string, fn: () => Promise<T>, key?: string): Promise<T> {
  return serial(async () => {
    const before = await snapshot(projectId);
    const result = await fn();
    const after = await snapshot(projectId);
    const changes = diff(before, after);
    if (!changes.length) return result;
    const stack = undoStack.get(projectId) ?? [];
    const last = stack[stack.length - 1];
    const now = Date.now();
    if (key && last && last.key === key && now - last.at < MERGE_MS) {
      // 合併：保留最早的 before，更新成最新的 after
      for (const c of changes) {
        const prev = last.changes.find((x) => x.table === c.table && x.id === c.id);
        if (prev) prev.after = c.after;
        else last.changes.push(c);
      }
      last.at = now;
    } else {
      stack.push({ label, projectId, changes, at: now, key });
      if (stack.length > LIMIT) stack.shift();
    }
    undoStack.set(projectId, stack);
    redoStack.set(projectId, []);
    emit();
    return result;
  });
}

export function undo(projectId: ID): Promise<string | null> {
  return serial(async () => {
    const e = undoStack.get(projectId)?.pop();
    if (!e) return null;
    await apply(e.changes, 'before');
    redoStack.set(projectId, [...(redoStack.get(projectId) ?? []), e]);
    emit();
    return e.label;
  });
}

export function redo(projectId: ID): Promise<string | null> {
  return serial(async () => {
    const e = redoStack.get(projectId)?.pop();
    if (!e) return null;
    await apply(e.changes, 'after');
    e.key = undefined; // 重做後不要再和下一個動作合併
    undoStack.get(projectId)?.push(e) ?? undoStack.set(projectId, [e]);
    emit();
    return e.label;
  });
}

export function clearHistory(projectId?: ID) {
  if (projectId) {
    undoStack.delete(projectId);
    redoStack.delete(projectId);
  } else {
    undoStack.clear();
    redoStack.clear();
  }
  emit();
}

export function historyState(projectId: ID | null) {
  const u = projectId ? undoStack.get(projectId) ?? [] : [];
  const r = projectId ? redoStack.get(projectId) ?? [] : [];
  return { canUndo: u.length > 0, canRedo: r.length > 0, undoLabel: u[u.length - 1]?.label ?? null, redoLabel: r[r.length - 1]?.label ?? null };
}

export function useHistory(projectId: ID | null) {
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => version,
  );
  return historyState(projectId);
}
