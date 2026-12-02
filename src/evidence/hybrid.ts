// 回答問題時找段落：關鍵字檢索 + 語意檢索（Gemini embedding），用 RRF 合併；不能用語意時只用關鍵字。
import type { Chunk, Purpose } from '../domain/types';
import { cosine, embedTexts, ensureChunkEmbeddings, semanticEnabled } from './embeddings';
import { diversify, fuseRankings, keywordRank, sectionWeight, type Ranked } from './retrieval';

export interface Retrieval {
  ranked: Ranked[];
  mode: 'keyword' | 'hybrid';
  /** 給使用者看的說明（例如這次有幾段還沒有語意向量、或為什麼退回關鍵字） */
  note: string | null;
}

/** 語意相似度太低的不算（Gemini embedding 的餘弦值，無關的段落大多在 0.3～0.5） */
const MIN_SIM = 0.3;

export async function retrievePassages(
  chunks: Chunk[],
  terms: string[],
  purposes: Purpose[],
  question: string,
  k: number,
  opts: { semantic?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<Retrieval> {
  const keyword = keywordRank(chunks, terms, purposes);
  const useSemantic = opts.semantic ?? semanticEnabled();
  if (!useSemantic || !chunks.length) return { ranked: diversify(keyword, k), mode: 'keyword', note: null };

  const kwScore = new Map(keyword.map((r) => [r.chunk.id, r.score]));
  // 先算摘要和關鍵字有命中的段落
  const priority = (c: Chunk) => (c.section === 'abstract' ? 1000 : 0) + (kwScore.get(c.id) ?? 0);
  const ens = await ensureChunkEmbeddings(chunks, priority, undefined, opts.fetchImpl);
  if (ens.error && !ens.vectors.size) return { ranked: diversify(keyword, k), mode: 'keyword', note: ens.error };

  let qv: Float32Array;
  try {
    [qv] = await embedTexts([[question, ...terms].join('\n')], 'RETRIEVAL_QUERY', opts.fetchImpl);
  } catch (e) {
    return { ranked: diversify(keyword, k), mode: 'keyword', note: (e as Error).message };
  }
  const semantic: Ranked[] = chunks
    .filter((c) => ens.vectors.has(c.id))
    .map((c) => ({ chunk: c, sim: cosine(qv, ens.vectors.get(c.id)!) }))
    .filter((r) => r.sim >= MIN_SIM)
    .map((r) => ({ chunk: r.chunk, score: r.sim * sectionWeight(r.chunk, purposes) }))
    .sort((a, b) => b.score - a.score);

  const notes: string[] = [];
  if (ens.error) notes.push(ens.error);
  if (ens.missing > 0) notes.push(`還有 ${ens.missing} 段沒有語意向量（每次最多新算一部分，下次回答會再補）`);
  return { ranked: fuseRankings(keyword, semantic, k), mode: 'hybrid', note: notes.join('；') || null };
}
