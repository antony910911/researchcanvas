import type {
  Answer,
  Chunk,
  Edge,
  ID,
  ModelRun,
  Paper,
  Project,
  Question,
  SearchRun,
} from '../domain/types';
import { LOCAL_OWNER, uid } from '../domain/types';
import type { SourceResult } from '../sources/types';
import { sha256Hex } from '../sources/text';
import { normTitle } from '../sources/normTitle';
import { db } from './db';

const now = () => Date.now();
const meta = () => ({ id: uid(), ownerId: LOCAL_OWNER, createdAt: now(), updatedAt: now() });

// ---------- 專案 ----------

export async function createProject(name: string, topic = ''): Promise<Project> {
  const p: Project = { ...meta(), name, topic, currentPoolVersion: 1, poolLocked: false };
  await db.projects.add(p);
  return p;
}

export async function updateProject(id: ID, patch: Partial<Project>) {
  await db.projects.update(id, { ...patch, updatedAt: now() });
}

export async function deleteProject(id: ID) {
  await db.transaction('rw', [db.projects, db.searchRuns, db.poolEntries, db.questions, db.answers, db.edges, db.modelRuns, db.imports, db.cards], async () => {
    await db.cards.where('projectId').equals(id).delete();
    const qs = await db.questions.where('projectId').equals(id).primaryKeys();
    await db.answers.where('questionId').anyOf(qs).delete();
    await db.questions.where('projectId').equals(id).delete();
    await db.edges.where('projectId').equals(id).delete();
    await db.poolEntries.where('projectId').equals(id).delete();
    await db.searchRuns.where('projectId').equals(id).delete();
    await db.modelRuns.where('projectId').equals(id).delete();
    await db.imports.where('projectId').equals(id).delete();
    await db.projects.delete(id);
  });
}

// ---------- 文獻與文獻池 ----------

/** 寫入搜尋結果；以 PMID / DOI 去重，回傳資料庫中的 paper id */
export async function upsertSourceResults(results: SourceResult[]): Promise<ID[]> {
  const ids: ID[] = [];
  for (const r of results) {
    const { pmid, doi } = r.paper.externalIds;
    let existing: Paper | undefined;
    if (pmid) existing = await db.papers.where('externalIds.pmid').equals(pmid).first();
    if (!existing && doi) existing = await db.papers.where('externalIds.doi').equals(doi).first();
    const pat = r.paper.patent;
    if (pat) {
      // 專利用公開號比對（不同專利常常標題一樣，例如「Solar cell」）
      existing = await db.papers.filter((p) => !!p.patent && p.patent.country === pat.country && p.patent.number === pat.number && p.patent.kind === pat.kind).first();
    } else if (!existing && !r.paper.isMock) {
      // 沒有共同識別碼時，以正規化標題 + 年份比對（避免同一篇在不同來源重複出現）
      const t = normTitle(r.paper.title);
      existing = await db.papers.filter((p) => !p.isMock && p.year === r.paper.year && normTitle(p.title) === t).first();
    }
    if (existing) {
      ids.push(existing.id);
      continue;
    }
    const paper: Paper = { ...meta(), ...r.paper };
    const chunks: Chunk[] = [];
    for (const c of r.chunks) chunks.push({ ...c, id: uid(), paperId: paper.id, textHash: await sha256Hex(c.text) });
    await db.transaction('rw', db.papers, db.chunks, async () => {
      await db.papers.add(paper);
      await db.chunks.bulkAdd(chunks);
    });
    ids.push(paper.id);
  }
  return ids;
}

export async function saveSearchRun(run: Omit<SearchRun, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>) {
  const r: SearchRun = { ...meta(), ...run };
  await db.searchRuns.add(r);
  return r;
}

export async function poolPaperIds(projectId: ID, version: number): Promise<ID[]> {
  const entries = await db.poolEntries.where('[projectId+poolVersion]').equals([projectId, version]).toArray();
  return entries.map((e) => e.paperId);
}

/**
 * 加入文獻池。若目前版本已鎖定，會建立新版本（複製前版全部文獻），
 * 舊版本保持不變，讓已產生的答案仍可對應當時的文獻池。
 */
export async function addToPool(projectId: ID, paperIds: ID[]): Promise<number> {
  return db.transaction('rw', db.projects, db.poolEntries, async () => {
    const p = await db.projects.get(projectId);
    if (!p) throw new Error('找不到專案');
    let version = p.currentPoolVersion;
    const current = await poolPaperIds(projectId, version);
    if (p.poolLocked) {
      version += 1;
      await db.poolEntries.bulkAdd(
        current.map((paperId) => ({ id: uid(), ownerId: LOCAL_OWNER, projectId, paperId, poolVersion: version, addedAt: now() })),
      );
      await db.projects.update(projectId, { currentPoolVersion: version, poolLocked: false, updatedAt: now() });
    }
    const existing = new Set(current);
    const fresh = [...new Set(paperIds)].filter((id) => !existing.has(id));
    await db.poolEntries.bulkAdd(
      fresh.map((paperId) => ({ id: uid(), ownerId: LOCAL_OWNER, projectId, paperId, poolVersion: version, addedAt: now() })),
    );
    return version;
  });
}

export async function removeFromPool(projectId: ID, paperId: ID) {
  const p = await db.projects.get(projectId);
  if (!p) return;
  if (p.poolLocked) throw new Error('文獻池已鎖定，無法移除；請先新增文獻以建立新版本');
  await db.poolEntries
    .where('[projectId+poolVersion]')
    .equals([projectId, p.currentPoolVersion])
    .filter((e) => e.paperId === paperId)
    .delete();
}

export async function setPoolLocked(projectId: ID, locked: boolean) {
  await updateProject(projectId, { poolLocked: locked });
}

export async function poolChunks(projectId: ID, version: number): Promise<{ chunks: Chunk[]; papers: Paper[] }> {
  const ids = await poolPaperIds(projectId, version);
  const papers = (await db.papers.bulkGet(ids)).filter((p): p is Paper => !!p);
  const chunks = await db.chunks.where('paperId').anyOf(ids).toArray();
  return { chunks, papers };
}

// ---------- 問題便利貼 ----------

export async function createQuestion(projectId: ID, text: string, x: number, y: number, color?: string): Promise<Question> {
  const q: Question = {
    ...meta(),
    projectId,
    text,
    x,
    y,
    purposes: [],
    keywords: [],
    userNotes: '',
    reviewStatus: 'unreviewed',
    latestAnswerId: null,
    ...(color ? { color } : {}),
  };
  await db.questions.add(q);
  return q;
}

export async function updateQuestion(id: ID, patch: Partial<Question>) {
  await db.questions.update(id, { ...patch, updatedAt: now() });
}

export async function deleteQuestion(id: ID) {
  await db.transaction('rw', db.questions, db.answers, db.edges, async () => {
    await db.answers.where('questionId').equals(id).delete();
    await db.edges.filter((e) => e.source === id || e.target === id).delete();
    await db.questions.delete(id);
  });
}

/** 答案只新增不修改：重新分析會產生新版本 */
export async function saveAnswer(a: Answer) {
  await db.transaction('rw', db.answers, db.questions, async () => {
    await db.answers.add(a);
    await db.questions.update(a.questionId, { latestAnswerId: a.id, updatedAt: now() });
  });
}

// ---------- 關聯 ----------

export async function addEdge(projectId: ID, source: ID, target: ID, label = ''): Promise<Edge | null> {
  if (source === target) return null;
  const dup = await db.edges
    .where('projectId')
    .equals(projectId)
    .filter((e) => (e.source === source && e.target === target) || (e.source === target && e.target === source))
    .first();
  if (dup) return dup;
  const e: Edge = { ...meta(), projectId, source, target, label };
  await db.edges.add(e);
  return e;
}

export async function updateEdge(id: ID, patch: Partial<Edge>) {
  await db.edges.update(id, { ...patch, updatedAt: now() });
}

export async function deleteEdges(ids: ID[]) {
  await db.edges.bulkDelete(ids);
}

// ---------- 模型紀錄 ----------

export async function logModelRun(run: Omit<ModelRun, 'id' | 'ownerId' | 'at'>) {
  await db.modelRuns.add({ ...run, id: uid(), ownerId: LOCAL_OWNER, at: now() });
}
