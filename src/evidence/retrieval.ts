// 池內二次檢索（M0：詞彙比對 + 目的章節加權）。M2 改為 BM25 + 向量混合檢索並以 RRF 融合。
import { purposeDef } from '../domain/purposes';
import type { Chunk, Purpose } from '../domain/types';
import { termHits } from '../sources/text';

export interface Ranked {
  chunk: Chunk;
  score: number;
}

export function rankChunks(chunks: Chunk[], terms: string[], purposes: Purpose[], k = 8): Ranked[] {
  const weight = (c: Chunk) =>
    purposes.length ? Math.max(...purposes.map((p) => purposeDef(p).sectionWeights[c.section] ?? 1)) : 1;
  return chunks
    .map((chunk) => ({ chunk, score: termHits(chunk.text, terms) * weight(chunk) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}
