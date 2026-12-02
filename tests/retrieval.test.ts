import { describe, expect, it } from 'vitest';
import type { Chunk } from '../src/domain/types';
import { PER_PAPER, rankChunks } from '../src/evidence/retrieval';

let n = 0;
const ch = (paperId: string, text: string, section: Chunk['section'] = 'abstract'): Chunk => ({ id: `c${++n}`, paperId, section, ordinal: n, text, page: null, xmlParagraphId: null, textHash: '' });

describe('池內二次檢索', () => {
  it('片語沒有完整出現時，大部分字有出現也算命中（以前會漏掉）', () => {
    const a = ch('p1', 'Digestion of food waste under anaerobic conditions increased methane yield.');
    const r = rankChunks([a], ['anaerobic digestion'], []);
    expect(r.map((x) => x.chunk.id)).toEqual([a.id]);
  });

  it('連字號與複數不影響比對', () => {
    const a = ch('p1', 'Co-digestion improved biogas yields in pilot-scale reactors.');
    expect(rankChunks([a], ['co digestion', 'pilot scale reactor'], [])).toHaveLength(1);
  });

  it('每段都有的主題詞分數低，只有少數段落有的關鍵詞分數高', () => {
    const generic = Array.from({ length: 6 }, (_, i) => ch(`g${i}`, `Solar cells are studied here with solar modules, case ${i}.`));
    const specific = ch('s1', 'Solar cells retained 90% efficiency after damp heat encapsulation testing.');
    const r = rankChunks([...generic, specific], ['solar cell', 'encapsulation', 'damp heat'], []);
    expect(r[0].chunk.id).toBe(specific.id);
  });

  it('同一篇全文的很多段不會把其他文獻擠掉', () => {
    const full = Array.from({ length: 10 }, () => ch('big', 'Methane yield and methane production from anaerobic digestion of manure.', 'results'));
    const others = [ch('a', 'Anaerobic digestion methane yield of straw.'), ch('b', 'Methane yield in anaerobic digestion of algae.')];
    const r = rankChunks([...full, ...others], ['methane yield', 'anaerobic digestion'], [], 4);
    const papers = r.map((x) => x.chunk.paperId);
    expect(papers.filter((p) => p === 'big')).toHaveLength(PER_PAPER);
    expect(papers).toEqual(expect.arrayContaining(['a', 'b']));
  });

  it('名額還有剩時，同一篇可以補更多段', () => {
    const full = Array.from({ length: 5 }, () => ch('big', 'Methane yield from anaerobic digestion.'));
    expect(rankChunks(full, ['methane yield'], [], 8)).toHaveLength(5);
  });

  it('完全無關的段落不會被選上', () => {
    expect(rankChunks([ch('x', 'Protein folding in yeast.')], ['anaerobic digestion'], [])).toEqual([]);
  });
});
