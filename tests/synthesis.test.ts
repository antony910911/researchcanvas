import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { mockProvider } from '../src/ai/mockProvider';
import { buildPrompt } from '../src/ai/prompts';
import type { AIProvider, StructuredRequest, SynthesizeOutput } from '../src/ai/types';
import { validateSynthesize } from '../src/ai/validate';
import { db, ResearchDB, SYNC_TABLES, useDatabase } from '../src/db/db';
import { exportProject, importProject } from '../src/db/exporter';
import { undo, undoable } from '../src/db/history';
import { createDemoProject } from '../src/mock/seed';
import { analyzeQuestion } from '../src/services/questionService';
import { buildSynthesisInput, deleteCard, gateSynthesis, placeInsights, runSynthesis } from '../src/services/synthesisService';
import { SYNC_TABLES as SERVER_TABLES } from '../worker/sync';

beforeEach(async () => {
  useDatabase(new ResearchDB('syn-' + Math.random()));
  await db.open();
});

async function answeredDemo() {
  const p = await createDemoProject();
  const qs = await db.questions.where('projectId').equals(p.id).toArray();
  for (const q of qs) await analyzeQuestion(mockProvider, q.id);
  return { p, qs: await db.questions.where('projectId').equals(p.id).toArray() };
}

/** 回傳固定輸出的假模型 */
const fixed = (out: unknown): AIProvider => ({
  ...mockProvider,
  async generateStructured<T>(req: StructuredRequest<T>) {
    return { data: req.validate(out), provider: 'gemini', model: 'g', isMock: false, inputTokens: 0, outputTokens: 0, costUsd: 0 };
  },
});

describe('知識收斂', () => {
  it('送給 AI 的內容：問題、結論（含狀態）與原文引句，編號從 0 開始', async () => {
    const { p, qs } = await answeredDemo();
    const { input, ctx } = await buildSynthesisInput(p.id, qs.map((q) => q.id));
    expect(input.notes.length).toBe(qs.filter((q) => q.text.trim()).length);
    const withClaims = input.notes.find((n) => n.claims.length)!;
    expect(withClaims.claims[0]).toMatchObject({ index: 0, status: expect.any(String) });
    expect(withClaims.claims[0].quotes.length).toBeGreaterThan(0);
    expect(ctx.notes[withClaims.index].claims[0].text).toBe(withClaims.claims[0].text);
    const prompt = buildPrompt('synthesize', input).user;
    expect(prompt).toContain('【便利貼 0】');
    expect(prompt).toContain('不可編造編號');
  });

  it('Mock：產生知識卡與未解問題卡，來源都連回真實的便利貼、答案版本與已驗證證據', async () => {
    const { p, qs } = await answeredDemo();
    const pv = await runSynthesis(mockProvider, p.id, qs.map((q) => q.id));
    expect(pv.isMock).toBe(true);
    const k = pv.cards.find((c) => c.kind === 'knowledge')!;
    expect(k).toBeTruthy();
    const src = k.sources[0];
    const q = qs.find((x) => x.id === src.questionId)!;
    expect(src.answerId).toBe(q.latestAnswerId);
    const a = (await db.answers.get(src.answerId!))!;
    for (const id of src.claimIds) expect(a.claims.some((c) => c.id === id)).toBe(true);
    for (const id of src.evidenceIds) expect(a.evidence.find((e) => e.id === id)?.verification).toBe('verified_quote');
  });

  it('AI 編造的便利貼或結論編號會被略過；沒有結論的知識卡、只有一個結論的矛盾卡會被丟掉', async () => {
    const { p, qs } = await answeredDemo();
    const { ctx } = await buildSynthesisInput(p.id, qs.map((q) => q.id));
    const ni = ctx.notes.findIndex((n) => n.claims.length >= 1);
    const out: SynthesizeOutput = {
      cards: [
        { kind: 'knowledge', title: '有依據', body: 'b', sources: [{ note: ni, claims: [0, 99] }, { note: 999, claims: [0] }] },
        { kind: 'knowledge', title: '沒有結論', body: 'b', sources: [{ note: ni, claims: [] }] },
        { kind: 'conflict', title: '只有一邊', body: 'b', sources: [{ note: ni, claims: [0] }] },
        { kind: 'gap', title: '還不知道？', body: 'b', sources: [{ note: ni, claims: [] }] },
      ],
      duplicates: [[ni, ni], [0, 1]],
    };
    const g = gateSynthesis(out, ctx);
    expect(g.cards.map((c) => c.title)).toEqual(['有依據', '還不知道？']);
    expect(g.dropped).toBe(2);
    expect(g.cards[0].warnings.length).toBe(2);
    expect(g.cards[0].sources).toHaveLength(1);
    expect(g.cards[1].evidenceLevel).toBe('none');
    expect(g.duplicates).toHaveLength(1);
  });

  it('來源結論有待查核或原文只部分支持時，知識卡標成部分有依據', async () => {
    const { p, qs } = await answeredDemo();
    const { ctx } = await buildSynthesisInput(p.id, qs.map((q) => q.id));
    const ni = ctx.notes.findIndex((n) => n.claims.length >= 1);
    ctx.notes[ni].claims[0] = { ...ctx.notes[ni].claims[0], status: 'ok', support: { verdict: 'partial', rationale: '' } };
    const g = gateSynthesis({ cards: [{ kind: 'knowledge', title: 't', body: 'b', sources: [{ note: ni, claims: [0] }] }], duplicates: [] }, ctx);
    expect(g.cards[0].evidenceLevel).toBe('partial');
  });

  it('確認後才放上白板：只新增卡片與關聯、不改既有便利貼；未解問題可以放成問題便利貼；可以復原', async () => {
    const { p, qs } = await answeredDemo();
    const before = JSON.stringify((await db.questions.where('projectId').equals(p.id).toArray()).map((q) => [q.id, q.text, q.latestAnswerId]));
    const pv = await runSynthesis(mockProvider, p.id, qs.map((q) => q.id));
    expect(await db.cards.count()).toBe(0); // 預覽不寫入
    const all = pv.cards.map((_, i) => i);
    const gaps = pv.cards.filter((c) => c.kind === 'gap').length;
    const r = await undoable(p.id, '知識收斂', () => placeInsights(pv, all, { gapsAsQuestions: true }));
    expect(r.cards).toBe(pv.cards.length - gaps);
    expect(r.questions).toBe(gaps);
    const cards = await db.cards.where('projectId').equals(p.id).toArray();
    expect(cards.every((c) => c.synthesisId === pv.synthesisId && c.isMock)).toBe(true);
    const edges = await db.edges.where('projectId').equals(p.id).toArray();
    for (const c of cards) for (const s of c.sources) expect(edges.some((e) => e.source === s.questionId && e.target === c.id)).toBe(true);
    const newQs = (await db.questions.where('projectId').equals(p.id).toArray()).filter((q) => q.origin?.by === 'ai_synthesis');
    expect(newQs).toHaveLength(gaps);
    const after = (await db.questions.where('projectId').equals(p.id).toArray()).filter((q) => q.origin?.by !== 'ai_synthesis');
    expect(JSON.stringify(after.map((q) => [q.id, q.text, q.latestAnswerId]))).toBe(before);

    await undo(p.id);
    expect(await db.cards.count()).toBe(0);
    expect((await db.questions.where('projectId').equals(p.id).toArray()).some((q) => q.origin?.by === 'ai_synthesis')).toBe(false);
  });

  it('刪除卡片會一併刪掉它的關聯；匯出／匯入專案包含卡片；卡片會跨裝置同步', async () => {
    const { p, qs } = await answeredDemo();
    const pv = await runSynthesis(mockProvider, p.id, qs.map((q) => q.id));
    await placeInsights(pv, [0], { gapsAsQuestions: false });
    const [card] = await db.cards.toArray();
    const bundle = await exportProject(p.id);
    expect(bundle.cards).toHaveLength(1);
    await deleteCard(card.id);
    expect(await db.edges.filter((e) => e.target === card.id).count()).toBe(0);
    await importProject(bundle);
    expect(await db.cards.get(card.id)).toBeTruthy();
    expect(SYNC_TABLES).toContain('cards');
    expect(SERVER_TABLES).toContain('cards');
  });

  it('至少兩張便利貼才能收斂；模型輸出格式寬鬆處理', async () => {
    const { p, qs } = await answeredDemo();
    await expect(runSynthesis(mockProvider, p.id, [qs[0].id])).rejects.toThrow(/兩張/);
    expect(
      validateSynthesize({ cards: [{ kind: 'Knowledge', title: ' t ', sources: [{ note: '1', claims: ['0', 'x'] }] }, { kind: 'idea', title: 'x' }], duplicates: [[1], ['2', 3]] }),
    ).toEqual({ cards: [{ kind: 'knowledge', title: 't', body: '', sources: [{ note: 1, claims: [0] }] }], duplicates: [[2, 3]] });
    const pv = await runSynthesis(fixed({ cards: [], duplicates: [] }), p.id, qs.map((q) => q.id));
    expect(pv.cards).toEqual([]);
  });
});
