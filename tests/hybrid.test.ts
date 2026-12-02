import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, ResearchDB, useDatabase } from '../src/db/db';
import type { Chunk } from '../src/domain/types';
import { ensureChunkEmbeddings } from '../src/evidence/embeddings';
import { retrievePassages } from '../src/evidence/hybrid';

// 假的 embedding：每個維度代表一個概念，意思相近的詞落在同一維（模擬語意向量）
const CONCEPTS = [/instab|upset|failure|souring/i, /methane|biogas/i, /vfa|volatile fatty/i, /protein|yeast/i];
const fakeVec = (t: string) => CONCEPTS.map((re) => (re.test(t) ? 1 : 0.05));

function fakeFetch(log: { docs: number; queries: number; status?: number }) {
  return (async (_url: string, init: RequestInit) => {
    if (log.status) return new Response('{}', { status: log.status });
    const body = JSON.parse(String(init.body)) as { requests: { content: { parts: { text: string }[] }; taskType: string }[] };
    for (const r of body.requests) r.taskType === 'RETRIEVAL_QUERY' ? log.queries++ : log.docs++;
    return new Response(JSON.stringify({ embeddings: body.requests.map((r) => ({ values: fakeVec(r.content.parts[0].text) })) }));
  }) as typeof fetch;
}

let n = 0;
const ch = (paperId: string, text: string, section: Chunk['section'] = 'abstract'): Chunk => ({ id: `c${++n}`, paperId, section, ordinal: n, text, page: null, xmlParagraphId: null, textHash: `h${n}` });

beforeEach(() => useDatabase(new ResearchDB(`h-${Math.random()}`)));

describe('混合檢索（關鍵字＋語意）', () => {
  const upset = ch('p1', 'Process upset in digesters was preceded by rising acetate and propionate.');
  const kw = ch('p2', 'Instability of anaerobic digestion was monitored with pH sensors.');
  const off = ch('p3', 'Protein expression in yeast cells.');

  it('用字不同但意思相近的段落也找得到（只用關鍵字會漏掉）', async () => {
    const log = { docs: 0, queries: 0 };
    const kwOnly = await retrievePassages([upset, kw, off], ['instability'], [], '如何提前辨識厭氧醱酵失穩？', 5, { semantic: false });
    expect(kwOnly.ranked.map((r) => r.chunk.id)).toEqual([kw.id]);
    const r = await retrievePassages([upset, kw, off], ['instability'], [], 'early warning of digester instability', 5, { semantic: true, fetchImpl: fakeFetch(log) });
    expect(r.mode).toBe('hybrid');
    const ids = r.ranked.map((x) => x.chunk.id);
    expect(ids[0]).toBe(kw.id); // 兩邊都排前面的最優先
    expect(ids).toContain(upset.id);
    expect(ids).not.toContain(off.id);
  });

  it('向量只算一次，存起來下次直接用', async () => {
    const log = { docs: 0, queries: 0 };
    await retrievePassages([upset, kw], ['instability'], [], 'q', 5, { semantic: true, fetchImpl: fakeFetch(log) });
    expect(log.docs).toBe(2);
    await retrievePassages([upset, kw], ['instability'], [], 'q', 5, { semantic: true, fetchImpl: fakeFetch(log) });
    expect(log.docs).toBe(2);
    expect(log.queries).toBe(2);
    expect(await db.embeddings.count()).toBe(2);
  });

  it('一次最多新算 budget 段，摘要與關鍵字命中的先算', async () => {
    const log = { docs: 0, queries: 0 };
    const body = ch('p9', 'Unrelated methods text about reactors.', 'methods');
    const abs = ch('p9', 'Abstract about reactors.', 'abstract');
    const r = await ensureChunkEmbeddings([body, abs], (c) => (c.section === 'abstract' ? 1 : 0), 1, fakeFetch(log));
    expect(r.added).toBe(1);
    expect(r.vectors.has(abs.id)).toBe(true);
    expect(r.missing).toBe(1);
  });

  it('額度用完（429）時退回關鍵字檢索並說明', async () => {
    const r = await retrievePassages([upset, kw], ['instability'], [], 'q', 5, { semantic: true, fetchImpl: fakeFetch({ docs: 0, queries: 0, status: 429 }) });
    expect(r.mode).toBe('keyword');
    expect(r.ranked.map((x) => x.chunk.id)).toEqual([kw.id]);
    expect(r.note).toMatch(/額度/);
  });
});
