import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { mockProvider } from '../src/ai/mockProvider';
import { buildPrompt } from '../src/ai/prompts';
import { validateFollowUp, validatePropose } from '../src/ai/validate';
import { db, ResearchDB, useDatabase } from '../src/db/db';
import { clearHistory, undo, undoable } from '../src/db/history';
import { createProject, createQuestion, poolPaperIds } from '../src/db/repo';
import { analyzeQuestion } from '../src/services/questionService';
import { addFollowUp, draftFirstRound, placeFirstRound, PURPOSE_NOTE_COLOR, suggestFollowUps } from '../src/services/questionEngine';
import { mockSource } from '../src/sources';

beforeEach(async () => {
  useDatabase(new ResearchDB('qe-' + Math.random()));
  await db.open();
  clearHistory();
});

describe('第一輪問題', () => {
  it('文獻池空的：先初步檢索加入文獻池，再依四種目的產生草稿；記下主題與研究目的', async () => {
    const p = await createProject('p');
    const steps: string[] = [];
    const d = await draftFirstRound(mockProvider, p.id, { topic: '厭氧醱酵虛擬生物感測', aim: '找未來研究方向', searchIfEmpty: true, source: mockSource, onStep: (s) => steps.push(s) });
    expect(d.searched).toBeGreaterThan(0);
    expect((await poolPaperIds(p.id, 1)).length).toBe(d.searched);
    expect(new Set(d.questions.map((q) => q.purpose))).toEqual(new Set(['map', 'method', 'number', 'gap']));
    expect(d.questions.every((q) => q.text.startsWith('[MOCK]'))).toBe(true);
    expect(d.isMock).toBe(true);
    expect(steps).toContain('AI 提出第一輪問題…');
    const proj = (await db.projects.get(p.id))!;
    expect(proj).toMatchObject({ topic: '厭氧醱酵虛擬生物感測', aim: '找未來研究方向' });
    // 只用了 2 次 AI（組檢索式＋提問）
    expect(await db.modelRuns.where('projectId').equals(p.id).count()).toBe(2);
  });

  it('不勾選初步檢索時不會動文獻池；只用 1 次 AI', async () => {
    const p = await createProject('p');
    const d = await draftFirstRound(mockProvider, p.id, { topic: 'VFA 監測', aim: '', searchIfEmpty: false, source: mockSource });
    expect(d.searched).toBeNull();
    expect(d.paperCount).toBe(0);
    expect(await poolPaperIds(p.id, 1)).toEqual([]);
    expect(await db.modelRuns.where('projectId').equals(p.id).count()).toBe(1);
  });

  it('放上白板：依目的排成四欄、上色、標成 AI 建議與尚未探索；可以一次復原', async () => {
    const p = await createProject('p');
    await createQuestion(p.id, '原本就有的問題', 0, 0);
    const picked = [
      { purpose: 'map' as const, text: '有哪些技術路線？', why: 'w1' },
      { purpose: 'map' as const, text: '成熟度如何？', why: 'w2' },
      { purpose: 'gap' as const, text: '還有什麼沒解決？', why: 'w3' },
    ];
    const ids = await undoable(p.id, '放上第一輪問題', () => placeFirstRound(p.id, picked, false));
    const qs = (await db.questions.bulkGet(ids)).map((q) => q!);
    expect(qs.map((q) => q.color)).toEqual([PURPOSE_NOTE_COLOR.map, PURPOSE_NOTE_COLOR.map, PURPOSE_NOTE_COLOR.gap]);
    expect(qs[0].x).toBe(qs[1].x);
    expect(qs[1].y).toBeGreaterThan(qs[0].y);
    expect(qs[2].x).toBeGreaterThan(qs[0].x);
    expect(qs[0].y).toBeGreaterThan(0); // 放在原有便利貼下方
    expect(qs[0]).toMatchObject({ explore: 'open', purposes: [{ purpose: 'map', source: 'ai' }], origin: { by: 'ai_first_round', why: 'w1' } });
    await undo(p.id);
    expect(await db.questions.where('projectId').equals(p.id).count()).toBe(1);
  });
});

describe('追問', () => {
  it('有答案才能追問；同一個答案只問一次 AI；加入時連線並可復原', async () => {
    const p = await createProject('p');
    const q = await createQuestion(p.id, 'VFA 監測有哪些方法？', 100, 100);
    await expect(suggestFollowUps(mockProvider, q.id)).rejects.toThrow('還沒有答案');
    await analyzeQuestion(mockProvider, q.id);
    const before = await db.modelRuns.count();
    const items = await suggestFollowUps(mockProvider, q.id);
    expect(items.length).toBeGreaterThanOrEqual(2);
    expect(items.length).toBeLessThanOrEqual(3);
    await suggestFollowUps(mockProvider, q.id);
    expect(await db.modelRuns.count()).toBe(before + 1);

    const child = await undoable(p.id, '加入追問', () => addFollowUp(q.id, items[0]));
    expect(child.y).toBeGreaterThan(100);
    expect(child.origin).toMatchObject({ by: 'ai_follow_up', parentId: q.id, isMock: true });
    const edge = await db.edges.where('projectId').equals(p.id).first();
    expect(edge).toMatchObject({ source: q.id, target: child.id, label: '追問' });
    await undo(p.id);
    expect(await db.questions.get(child.id)).toBeUndefined();
    expect(await db.edges.count()).toBe(0);
  });
});

describe('提示詞與輸出驗證', () => {
  it('第一輪提示詞要求只提問、不放答案，並附上文獻與已有問題', () => {
    const pr = buildPrompt('propose_questions', { topic: 'T', aim: 'A', papers: [{ title: 'Paper X', year: 2020, snippet: 's' }], existing: ['舊問題'] });
    expect(pr.user).toContain('不要在問題裡放答案');
    expect(pr.user).toContain('Paper X（2020）');
    expect(pr.user).toContain('舊問題');
  });
  it('驗證：未知目的拒絕、去掉重複、追問最多 3 個', () => {
    expect(() => validatePropose({ questions: [{ purpose: 'x', text: 'a' }] })).toThrow();
    expect(() => validatePropose({ questions: [] })).toThrow();
    const ok = validatePropose({ questions: [{ purpose: 'map', text: 'a', why: '' }, { purpose: 'map', text: 'a', why: '' }] });
    expect(ok.questions).toHaveLength(1);
    const f = validateFollowUp({ questions: ['a', 'b', 'c', 'd'].map((t) => ({ purpose: 'gap', text: t, why: '' })) });
    expect(f.questions).toHaveLength(3);
  });
});
