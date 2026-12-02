import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { mockProvider } from '../src/ai/mockProvider';
import { PROVIDERS } from '../src/ai/registry';
import { db, ResearchDB, useDatabase } from '../src/db/db';
import { exportProject, importProject, toMarkdown } from '../src/db/exporter';
import { addToPool, createProject, createQuestion, poolPaperIds, setPoolLocked, updateQuestion } from '../src/db/repo';
import { createDemoProject } from '../src/mock/seed';
import { analyzeQuestion, classifyAll } from '../src/services/questionService';

beforeEach(async () => {
  useDatabase(new ResearchDB('test-' + Math.random()));
  await db.open();
});

describe('示範專案與 Mock 流程', () => {
  it('建立的文獻全部標記為 MOCK', async () => {
    const p = await createDemoProject();
    const ids = await poolPaperIds(p.id, 1);
    expect(ids.length).toBeGreaterThan(3);
    const papers = await db.papers.bulkGet(ids);
    for (const paper of papers) {
      expect(paper!.isMock).toBe(true);
      expect(paper!.title.startsWith('[MOCK]')).toBe(true);
      expect(paper!.externalIds.pmid).toMatch(/^MOCK-/);
      expect(paper!.externalIds.doi).toBeNull();
    }
    const runs = await db.searchRuns.toArray();
    expect(runs[0].isMock).toBe(true);
    expect(runs[0].booleanQuery).toContain('AND');
  });

  it('分析問題：所有 Mock 引用都通過證據閘門且屬於文獻池', async () => {
    const p = await createDemoProject();
    const q = (await db.questions.where('projectId').equals(p.id).toArray()).find((x) => x.text.includes('軟感測器'))!;
    const a = await analyzeQuestion(mockProvider, q.id);
    expect(a.isMock).toBe(true);
    expect(a.evidence.length).toBeGreaterThan(0);
    const pool = new Set(await poolPaperIds(p.id, a.poolVersion));
    for (const e of a.evidence) {
      expect(e.verification).toBe('verified_quote');
      expect(pool.has(e.paperId)).toBe(true);
      const chunk = await db.chunks.get(e.chunkId);
      expect(chunk!.text.slice(e.quoteStart, e.quoteEnd).toLowerCase()).toBe(e.quote.toLowerCase());
    }
    expect(a.claims.some((c) => c.kind === 'ai_inference')).toBe(true);
    const updated = await db.questions.get(q.id);
    expect(updated!.latestAnswerId).toBe(a.id);
    expect((await db.modelRuns.toArray()).every((r) => r.isMock && r.costUsd === 0)).toBe(true);
  });

  it('文獻池沒有相關段落時，不產生任何引用', async () => {
    const p = await createProject('empty');
    const q = await createQuestion(p.id, '如何建立 VFA 軟感測器？', 0, 0);
    const a = await analyzeQuestion(mockProvider, q.id);
    expect(a.evidence).toHaveLength(0);
    expect(a.claims.every((c) => c.status === 'insufficient_evidence' && c.kind === 'ai_inference')).toBe(true);
  });

  it('重新分析會產生新答案版本，舊版不變', async () => {
    const p = await createDemoProject();
    const q = (await db.questions.where('projectId').equals(p.id).first())!;
    const a1 = await analyzeQuestion(mockProvider, q.id);
    const a2 = await analyzeQuestion(mockProvider, q.id);
    expect(a1.id).not.toBe(a2.id);
    expect(await db.answers.where('questionId').equals(q.id).count()).toBe(2);
    expect((await db.answers.get(a1.id))!.claims).toEqual(a1.claims);
  });

  it('歸納目的：AI 不覆寫使用者手動設定', async () => {
    const p = await createDemoProject();
    const qs = await db.questions.where('projectId').equals(p.id).toArray();
    const manual = qs.find((q) => q.text.includes('技術路線'))!;
    await updateQuestion(manual.id, { purposes: [{ purpose: 'gap', source: 'user' }] });
    await classifyAll(mockProvider, p.id);
    const after = await db.questions.where('projectId').equals(p.id).toArray();
    expect(after.find((q) => q.id === manual.id)!.purposes).toEqual([{ purpose: 'gap', source: 'user' }]);
    const byText = (s: string) => after.find((q) => q.text.includes(s))!.purposes.map((t) => t.purpose);
    expect(byText('如何建立')).toContain('method');
    expect(byText('門檻')).toContain('number');
    expect(byText('為什麼')).toContain('gap');
  });

  it('鎖定的文獻池加入新文獻會開新版本', async () => {
    const p = await createDemoProject();
    const v1 = await poolPaperIds(p.id, 1);
    await setPoolLocked(p.id, true);
    const extra = await db.papers.add({ ...(await db.papers.get(v1[0]))!, id: 'extra', externalIds: { pmid: 'MOCK-X', pmcid: null, doi: null } });
    const v = await addToPool(p.id, [extra]);
    expect(v).toBe(2);
    expect(await poolPaperIds(p.id, 1)).toHaveLength(v1.length);
    expect(await poolPaperIds(p.id, 2)).toHaveLength(v1.length + 1);
  });

  it('匯出 → 匯入 往返一致，Markdown 含 MOCK 警示', async () => {
    const p = await createDemoProject();
    const q = (await db.questions.where('projectId').equals(p.id).first())!;
    await analyzeQuestion(mockProvider, q.id);
    const bundle = await exportProject(p.id);
    const md = toMarkdown(bundle);
    expect(md).toContain('MOCK');
    expect(md).toContain('[E1]');

    useDatabase(new ResearchDB('test-import-' + Math.random()));
    await db.open();
    await importProject(JSON.parse(JSON.stringify(bundle)));
    const again = await exportProject(p.id);
    expect(again.questions).toEqual(bundle.questions);
    expect(again.answers).toEqual(bundle.answers);
    expect(again.chunks.length).toBe(bundle.chunks.length);
  });

  it('未實作的 provider 會明確報錯', async () => {
    const claude = PROVIDERS.find((x) => x.id === 'claude')!;
    expect(claude.implemented).toBe(false);
    await expect(claude.generateStructured({ task: 'classify_purpose', input: {}, validate: (v) => v })).rejects.toThrow(/尚未實作/);
  });
});

describe('找數字', () => {
  it('門檻問題優先找到滴定比值段落並抽出數值與出處', async () => {
    const p = await createDemoProject();
    const q = (await db.questions.where('projectId').equals(p.id).toArray()).find((x) => x.text.includes('門檻'))!;
    await updateQuestion(q.id, { purposes: [{ purpose: 'number', source: 'user' }] });
    const a = await analyzeQuestion(mockProvider, q.id);
    const first = await db.papers.get(a.evidence[0].paperId);
    expect(first!.title).toMatch(/VFA\/alkalinity/);
    expect(a.measurements.some((m) => m.value === 0.4 && m.evidenceId)).toBe(true);
  });
});
