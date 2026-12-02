import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { mockProvider } from '../src/ai/mockProvider';
import { buildPrompt } from '../src/ai/prompts';
import type { AIProvider, JudgeClaimsInput, StructuredRequest } from '../src/ai/types';
import { validateJudgeClaims } from '../src/ai/validate';
import { db, ResearchDB, useDatabase } from '../src/db/db';
import { createDemoProject } from '../src/mock/seed';
import { analyzeQuestion } from '../src/services/questionService';

beforeEach(async () => {
  useDatabase(new ResearchDB('sup-' + Math.random()));
  await db.open();
});

/** 回答照 Mock 的規則產生，但標成真實模型；支持度判斷依 verdictFor 回傳 */
function realish(verdictFor: (text: string, i: number) => string | Error): AIProvider & { inputs: JudgeClaimsInput[] } {
  const inputs: JudgeClaimsInput[] = [];
  return {
    ...mockProvider,
    id: 'gemini',
    isMock: false,
    inputs,
    async generateStructured<T>(req: StructuredRequest<T>) {
      if (req.task === 'judge_claims') {
        const input = req.input as JudgeClaimsInput;
        inputs.push(input);
        const v = input.claims.map((c) => verdictFor(c.text, c.index));
        const err = v.find((x) => x instanceof Error);
        if (err) throw err;
        const data = req.validate({ judgements: input.claims.map((c, i) => ({ index: c.index, verdict: v[i], rationale: `理由 ${c.index}` })) });
        return { data, provider: 'gemini', model: 'gemini-test', isMock: false, inputTokens: 0, outputTokens: 0, costUsd: 0 };
      }
      const r = await mockProvider.generateStructured(req);
      return { ...r, provider: 'gemini', model: 'gemini-test', isMock: false };
    },
  };
}

async function demoQuestion() {
  const p = await createDemoProject();
  return (await db.questions.where('projectId').equals(p.id).toArray()).find((x) => x.text.includes('軟感測器'))!;
}

describe('主張支持度判斷（L3）', () => {
  it('一個答案只多呼叫一次；每個結論只附它自己引用的原文段落', async () => {
    const q = await demoQuestion();
    const p = realish(() => 'supports');
    const a = await analyzeQuestion(p, q.id);
    expect(p.inputs).toHaveLength(1);
    const withEv = a.claims.filter((c) => c.status === 'ok' || c.status === 'needs_check');
    expect(p.inputs[0].claims.length).toBe(withEv.length);
    const evChunks = new Map(a.evidence.map((e) => [e.id, e.chunkId]));
    for (const item of p.inputs[0].claims) {
      const own = new Set(a.claims[item.index].evidenceIds.map((id) => evChunks.get(id)));
      for (const ps of item.passages) expect(own.has(ps.chunkId)).toBe(true);
    }
    expect(a.claims.filter((c) => c.support).every((c) => c.support!.verdict === 'supports')).toBe(true);
    expect(a.supportCheck).toEqual({ provider: 'gemini', model: 'gemini-test' });
  });

  it('原文只部分支持或相反時，原本通過的結論改成待查核，並附理由', async () => {
    const q = await demoQuestion();
    const a = await analyzeQuestion(realish((_, i) => (i === 0 ? 'partial' : 'contradicts')), q.id);
    const judged = a.claims.filter((c) => c.support);
    expect(judged.length).toBeGreaterThan(0);
    for (const c of judged) {
      expect(c.status).not.toBe('ok');
      expect(c.support!.rationale).toMatch(/理由/);
    }
  });

  it('判斷失敗不影響答案，只記錄原因', async () => {
    const q = await demoQuestion();
    const a = await analyzeQuestion(realish(() => new Error('Gemini 免費額度已達上限')), q.id);
    expect(a.claims.length).toBeGreaterThan(0);
    expect(a.supportCheck).toMatchObject({ error: expect.stringMatching(/額度/) });
    expect(a.claims.some((c) => c.support)).toBe(false);
  });

  it('Mock 模型不做支持度判斷', async () => {
    const q = await demoQuestion();
    const a = await analyzeQuestion(mockProvider, q.id);
    expect(a.supportCheck).toBeNull();
  });

  it('模型輸出格式寬鬆處理：大小寫、字串編號、未知判斷略過', () => {
    expect(validateJudgeClaims({ judgements: [{ index: '1', verdict: 'Partial', rationale: ' x ' }, { index: 2, verdict: 'maybe' }] })).toEqual({
      judgements: [{ index: 1, verdict: 'partial', rationale: 'x' }],
    });
  });

  it('提示詞要求數值、條件、因果與統計顯著性一致', () => {
    const p = buildPrompt('judge_claims', { claims: [{ index: 0, text: '活性碳使甲烷提高 50%', passages: [{ chunkId: 'c', section: 'results', text: 'no significant difference' }] }] });
    expect(p.user).toContain('統計顯著性');
    expect(p.user).toContain('【結論 0】活性碳使甲烷提高 50%');
  });
});
