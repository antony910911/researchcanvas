import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { mockProvider } from '../src/ai/mockProvider';
import { buildPrompt } from '../src/ai/prompts';
import type { AIProvider } from '../src/ai/types';
import { validateReview } from '../src/ai/validate';
import { db, ResearchDB, useDatabase } from '../src/db/db';
import { clearHistory, undo, undoable } from '../src/db/history';
import { addToPool, createProject, createQuestion } from '../src/db/repo';
import { REVIEWER_IDS } from '../src/domain/reviewers';
import { autoResearch } from '../src/services/autoResearch';
import { addFollowUp, reviewQuestion } from '../src/services/questionEngine';
import { runSearch } from '../src/services/searchService';
import { mockSource } from '../src/sources';

const NO_FILTERS = { yearFrom: null, yearTo: null, studyTypes: [], include: '', exclude: '' };

beforeEach(async () => {
  useDatabase(new ResearchDB('qe2-' + Math.random()));
  await db.open();
  clearHistory();
});

async function projectWithPool() {
  const p = await createProject('p');
  const { paperIds } = await runSearch(mockSource, p.id, 'VFA', { concepts: ['VFA'], synonyms: [], mesh: [], booleanQuery: 'VFA' }, NO_FILTERS, 15);
  await addToPool(p.id, paperIds);
  return p;
}

describe('審查小組', () => {
  it('六個角色一次 AI；沒變就沿用；建議的問題可以加到白板並標上角色', async () => {
    const p = await createProject('p');
    const q = await createQuestion(p.id, 'VFA 可以用軟感測器推估嗎？', 0, 0);
    const before = await db.modelRuns.count();
    const items = await reviewQuestion(mockProvider, q.id);
    expect(items.map((x) => x.role)).toEqual(REVIEWER_IDS);
    expect(items.every((x) => x.comments.length >= 1)).toBe(true);
    await reviewQuestion(mockProvider, q.id);
    expect(await db.modelRuns.count()).toBe(before + 1);
    // 換角色組合才重問
    const two = await reviewQuestion(mockProvider, q.id, ['critic', 'industry']);
    expect(two.map((x) => x.role)).toEqual(['critic', 'industry']);
    expect(await db.modelRuns.count()).toBe(before + 2);

    const sug = two[0].question!;
    const child = await undoable(p.id, '加入審查建議', () => addFollowUp(q.id, sug, { by: 'ai_review', role: 'critic' }));
    expect(child.origin).toMatchObject({ by: 'ai_review', role: 'critic', parentId: q.id, isMock: true });
    expect(await db.edges.where('projectId').equals(p.id).first()).toMatchObject({ label: '批判性審查員' });
    await undo(p.id);
    expect(await db.questions.get(child.id)).toBeUndefined();
  });

  it('驗證：未知角色或沒要求的角色丟掉；意見最多 3 點', () => {
    const v = validateReview(
      { reviews: [
        { role: 'critic', comments: ['a', 'b', 'c', 'd'], question: null },
        { role: 'critic', comments: ['dup'] },
        { role: 'alien', comments: ['x'] },
        { role: 'industry', comments: ['y'], question: { purpose: 'gap', text: '成本？', why: '' } },
      ] },
      ['critic', 'industry'],
    );
    expect(v.reviews).toHaveLength(2);
    expect(v.reviews[0].comments).toHaveLength(3);
    expect(v.reviews[1].question?.text).toBe('成本？');
    expect(() => validateReview({ reviews: [{ role: 'alien', comments: ['x'] }] })).toThrow();
  });

  it('提示詞：列出角色角度、禁止捏造文獻；沒有答案時只審問題', () => {
    const pr = buildPrompt('review_question', { topic: 'T', aim: '', question: 'Q？', claims: [], gaps: [], roles: [{ id: 'critic', label: '批判性審查員', lens: '挑毛病' }], existing: [] });
    expect(pr.user).toContain('critic（批判性審查員）：挑毛病');
    expect(pr.user).toContain('不要捏造文獻');
    expect(pr.user).toContain('還沒有答案');
  });
});

describe('自動研究模式', () => {
  it('依層數與便利貼上限往下追，標成待驗證，並可一次復原', async () => {
    const p = await projectWithPool();
    const q = await createQuestion(p.id, 'VFA 監測有哪些方法？', 0, 0);
    const r = await undoable(p.id, '自動研究', () => autoResearch(mockProvider, p.id, [q.id], { maxDepth: 1, maxNewNotes: 2, maxAICalls: 50, branch: 2 }));
    expect(r.newNoteIds).toHaveLength(2);
    expect(r.aiCalls).toBeGreaterThan(0);
    expect(r.aiCalls).toBe(await db.modelRuns.where('projectId').equals(p.id).count());
    const root = (await db.questions.get(q.id))!;
    expect(root.explore).toBe('to_verify');
    const kids = (await db.questions.bulkGet(r.newNoteIds)).map((x) => x!);
    expect(kids.every((k) => k.origin?.by === 'ai_auto' && k.origin.parentId === q.id)).toBe(true);
    // 第 1 層也有回答，但不再往下追
    expect(kids.every((k) => k.latestAnswerId)).toBe(true);
    expect(r.steps.filter((s) => s.kind === 'followed')).toHaveLength(1);
    expect(r.steps.filter((s) => s.kind === 'answered')).toHaveLength(2);
    expect(['done', 'max_notes']).toContain(r.stop);
    await undo(p.id);
    expect(await db.questions.where('projectId').equals(p.id).count()).toBe(1);
  });

  it('AI 次數預算不夠就停，不會超過', async () => {
    const p = await projectWithPool();
    const q = await createQuestion(p.id, 'VFA 監測有哪些方法？', 0, 0);
    const r = await autoResearch(mockProvider, p.id, [q.id], { maxDepth: 3, maxNewNotes: 10, maxAICalls: 5, branch: 2 });
    expect(r.stop).toBe('budget');
    expect(r.aiCalls).toBeLessThanOrEqual(5);
  });

  it('文獻池是空的：標成證據不足，不往下追', async () => {
    const p = await createProject('p');
    const q = await createQuestion(p.id, 'VFA 監測有哪些方法？', 0, 0);
    const r = await autoResearch(mockProvider, p.id, [q.id]);
    expect(r.newNoteIds).toHaveLength(0);
    expect((await db.questions.get(q.id))!.explore).toBe('insufficient');
    expect(r.steps[0].kind).toBe('insufficient');
  });

  it('按停止就停；連續出錯（例如額度用完）也會停', async () => {
    const p = await projectWithPool();
    const q1 = await createQuestion(p.id, 'A？', 0, 0);
    const q2 = await createQuestion(p.id, 'B？', 0, 300);
    const q3 = await createQuestion(p.id, 'C？', 0, 600);
    const stopped = await autoResearch(mockProvider, p.id, [q1.id], undefined, { signal: { cancelled: true } });
    expect(stopped.stop).toBe('cancelled');
    const broken: AIProvider = { ...mockProvider, isMock: false, generateStructured: async () => { throw new Error('Gemini 免費額度已達上限'); } };
    const r = await autoResearch(broken, p.id, [q1.id, q2.id, q3.id]);
    expect(r.stop).toBe('errors');
    expect(r.steps.filter((s) => s.kind === 'error')).toHaveLength(2);
  });
});

describe('回答格式寬鬆處理（Gemini 偶爾給的格式）', () => {
  it('baseline 是陣列或數字、value 是字串、evidenceRefs 是字串都不會整個失敗', async () => {
    const { validateAnswer } = await import('../src/ai/validate');
    const a = validateAnswer({
      evidence: [{ chunkId: 'c1', quote: 'q' }],
      claims: [{ text: 't', kind: 'fact', relation: 'supports', evidenceRefs: ['0'] }],
      measurements: [
        { value: '1,200', unit: 'mg/L', baseline: ['對照組', '未加藥'], conditions: { T: '37 °C' }, evidenceRef: '0' },
        { value: 'n/a', unit: 3, baseline: 7, conditions: '', evidenceRef: null },
        'garbage',
      ],
      limitations: '只有一種接種源',
    });
    expect(a.claims[0].evidenceRefs).toEqual([0]);
    expect(a.measurements).toEqual([
      { value: 1200, unit: 'mg/L', baseline: '對照組；未加藥', conditions: 'T: 37 °C', evidenceRef: 0 },
      { value: null, unit: '3', baseline: '7', conditions: null, evidenceRef: null },
    ]);
    expect(a.limitations).toEqual(['只有一種接種源']);
    expect(a.gaps).toEqual([]);
  });
});

describe('追問「換一批」', () => {
  it('會把看過的建議告訴 AI，換出不同的追問', async () => {
    const { analyzeQuestion } = await import('../src/services/questionService');
    const { suggestFollowUps } = await import('../src/services/questionEngine');
    const p = await projectWithPool();
    const q = await createQuestion(p.id, 'VFA 監測有哪些方法？', 0, 0);
    await analyzeQuestion(mockProvider, q.id);
    const first = (await suggestFollowUps(mockProvider, q.id)).map((x) => x.text);
    const second = (await suggestFollowUps(mockProvider, q.id, true)).map((x) => x.text);
    expect(second.length).toBeGreaterThan(0);
    expect(second.some((t) => first.includes(t))).toBe(false);
    const pr = buildPrompt('follow_up', { topic: '', question: 'Q', claims: [], gaps: [], existing: [], avoid: ['舊建議'] });
    expect(pr.user).toContain('想換一批');
    expect(pr.user).toContain('舊建議');
  });
});
