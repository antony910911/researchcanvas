import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { mockProvider } from '../src/ai/mockProvider';
import { db, ResearchDB, useDatabase } from '../src/db/db';
import { clearHistory, historyState, redo, undo, undoable } from '../src/db/history';
import { addEdge, createProject, createQuestion, deleteQuestion, updateProject, updateQuestion } from '../src/db/repo';
import { topicNodeId } from '../src/domain/topic';
import { createDemoProject } from '../src/mock/seed';
import { answerMany, notesNeedingAnswer } from '../src/services/questionService';
import { addToPool } from '../src/db/repo';

beforeEach(async () => {
  useDatabase(new ResearchDB('test-' + Math.random()));
  await db.open();
  clearHistory();
});

describe('復原／重做', () => {
  it('新增便利貼可以復原與重做', async () => {
    const p = await createProject('p');
    const q = await undoable(p.id, '新增便利貼', () => createQuestion(p.id, 'A', 0, 0));
    expect(historyState(p.id).canUndo).toBe(true);
    expect(await undo(p.id)).toBe('新增便利貼');
    expect(await db.questions.get(q.id)).toBeUndefined();
    expect(historyState(p.id).canRedo).toBe(true);
    await redo(p.id);
    expect((await db.questions.get(q.id))?.text).toBe('A');
  });

  it('刪除便利貼後復原，答案與關聯一起回來', async () => {
    const p = await createDemoProject();
    const qs = await db.questions.where('projectId').equals(p.id).toArray();
    const target = qs[0];
    await answerMany(mockProvider, [target.id]);
    const before = await db.questions.get(target.id);
    const edgeCount = await db.edges.where('projectId').equals(p.id).count();
    await undoable(p.id, '刪除便利貼', () => deleteQuestion(target.id));
    expect(await db.questions.get(target.id)).toBeUndefined();
    expect(await db.answers.where('questionId').equals(target.id).count()).toBe(0);
    await undo(p.id);
    const back = await db.questions.get(target.id);
    expect(back?.text).toBe(before?.text);
    expect(back?.latestAnswerId).toBe(before?.latestAnswerId);
    expect(await db.answers.get(before!.latestAnswerId!)).toBeTruthy();
    expect(await db.edges.where('projectId').equals(p.id).count()).toBe(edgeCount);
    // 墓碑已清掉，不會在同步時把它刪回去
    expect(await db.tombstones.get(`questions:${target.id}`)).toBeUndefined();
  });

  it('連續換顏色合併成一步；新動作會清掉重做', async () => {
    const p = await createProject('p');
    const q = await createQuestion(p.id, 'A', 0, 0, '#111111');
    for (const c of ['#222222', '#333333', '#444444']) await undoable(p.id, '換顏色', () => updateQuestion(q.id, { color: c }), 'color:' + q.id);
    await undo(p.id);
    expect((await db.questions.get(q.id))?.color).toBe('#111111');
    expect(historyState(p.id).canUndo).toBe(false);
    await redo(p.id);
    expect((await db.questions.get(q.id))?.color).toBe('#444444');
    await undo(p.id);
    await undoable(p.id, '移動', () => updateQuestion(q.id, { x: 50 }));
    expect(historyState(p.id).canRedo).toBe(false);
  });

  it('復原只還原那個動作改到的資料，不蓋掉之後別的修改', async () => {
    const p = await createProject('p');
    const a = await createQuestion(p.id, 'A', 0, 0);
    const b = await createQuestion(p.id, 'B', 0, 0);
    await undoable(p.id, '移動', () => updateQuestion(a.id, { x: 100 }));
    await updateQuestion(b.id, { text: 'B2' }); // 例如從另一台裝置同步進來
    await undo(p.id);
    expect((await db.questions.get(a.id))?.x).toBe(0);
    expect((await db.questions.get(b.id))?.text).toBe('B2');
  });

  it('主題便利貼的位置與文字也能復原；沒有變化的動作不進歷史', async () => {
    const p = await createProject('p', '大主題');
    await undoable(p.id, '移動', () => updateProject(p.id, { topicX: 10, topicY: -200 }));
    await undoable(p.id, '沒事', async () => undefined);
    expect(historyState(p.id).undoLabel).toBe('移動');
    await undo(p.id);
    const back = await db.projects.get(p.id);
    expect(back?.topicX).toBeUndefined();
    expect(back?.topic).toBe('大主題');
  });
});

describe('文獻自動對應到便利貼', () => {
  it('只挑還沒回答、或文獻池更新過的便利貼', async () => {
    const p = await createDemoProject();
    const all = await notesNeedingAnswer(p.id);
    expect(all.todo.length).toBe(all.total);
    const r = await answerMany(mockProvider, all.todo);
    expect(r.ok).toBe(all.total);
    expect((await notesNeedingAnswer(p.id)).todo).toEqual([]);
    // 每張答案的證據都來自文獻池
    const qs = await db.questions.where('projectId').equals(p.id).toArray();
    const a = await db.answers.get(qs[0].latestAnswerId!);
    expect(a!.evidence.length).toBeGreaterThan(0);

    // 鎖定後再加文獻 → 新版本，舊答案標為需要重新對應
    await db.projects.update(p.id, { poolLocked: true });
    const extra = (await db.papers.toArray()).slice(0, 1).map((x) => x.id);
    await addToPool(p.id, extra);
    expect((await notesNeedingAnswer(p.id)).todo.length).toBe(all.total);
  });

  it('問題沒改過時，重新回答沿用關鍵字，少一次 AI 呼叫', async () => {
    const p = await createDemoProject();
    const [q] = await db.questions.where('projectId').equals(p.id).toArray();
    const count = () => db.modelRuns.where('projectId').equals(p.id).count();
    await answerMany(mockProvider, [q.id]);
    const a = await count();
    await answerMany(mockProvider, [q.id]);
    expect((await count()) - a).toBe(1);
    await updateQuestion(q.id, { text: q.text + '？' });
    const b = await count();
    await answerMany(mockProvider, [q.id]);
    expect((await count()) - b).toBe(2);
  });

  it('示範專案有主題位置，並由主題連到第一個問題', async () => {
    const p = await createDemoProject();
    const proj = await db.projects.get(p.id);
    expect(proj?.topicY).toBeLessThan(0);
    const edges = await db.edges.where('projectId').equals(p.id).toArray();
    expect(edges.some((e) => e.source === topicNodeId(p.id))).toBe(true);
    expect(await addEdge(p.id, topicNodeId(p.id), topicNodeId(p.id))).toBeNull();
  });
});
