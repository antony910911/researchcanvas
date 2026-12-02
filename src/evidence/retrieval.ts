// 池內二次檢索：詞彙比對 + 稀有度加權（類似 BM25 的 IDF）+ 目的章節加權 + 每篇文獻的段落數上限。
import { purposeDef } from '../domain/purposes';
import type { Chunk, Purpose } from '../domain/types';
import { stem, tokenize } from '../sources/text';

export interface Ranked {
  chunk: Chunk;
  score: number;
}

/** 同一篇文獻最多先選幾段，避免一篇全文的很多段把其他文獻的摘要擠掉 */
export const PER_PAPER = 2;

const words = (t: string) => tokenize(t.replace(/-/g, ' ')).map(stem);

/**
 * 一個檢索詞在這段文字裡的命中程度（0～2）：
 * - 片語完整出現：2
 * - 片語的字大部分出現（至少一半）：依比例給分，例如 "anaerobic digestion" 只出現 digestion 得 0.5
 * - 單字出現：1
 */
export function termScore(textWords: Set<string>, lower: string, term: string): number {
  const t = term.toLowerCase().trim();
  if (!t) return 0;
  const ws = words(t);
  if (!ws.length) return lower.includes(t) ? 1 : 0; // 中文等沒有空白分隔的詞：直接找子字串
  if (ws.length === 1) return textWords.has(ws[0]) ? 1 : 0;
  if (lower.replace(/-/g, ' ').includes(t.replace(/-/g, ' '))) return 2;
  const hit = ws.filter((w) => textWords.has(w)).length;
  return hit / ws.length >= 0.5 ? hit / ws.length : 0;
}

/** 關鍵字檢索：所有命中的段落，依分數由高到低（還沒限制篇數） */
export function keywordRank(chunks: Chunk[], terms: string[], purposes: Purpose[]): Ranked[] {
  const uniq = [...new Set(terms.map((t) => t.trim()).filter(Boolean))];
  const prepared = chunks.map((chunk) => ({ chunk, words: new Set(words(chunk.text)), lower: chunk.text.toLowerCase() }));
  const scores = prepared.map((p) => uniq.map((t) => termScore(p.words, p.lower, t)));
  // 稀有度：很多段都有的詞（例如主題本身）分數低，只有少數段落有的詞分數高
  const n = Math.max(1, prepared.length);
  const idf = uniq.map((_, j) => {
    const df = scores.filter((s) => s[j] > 0).length;
    return Math.log(1 + (n - df + 0.5) / (df + 0.5));
  });
  return prepared
    .map((p, i) => {
      const matched = scores[i].filter((s) => s > 0).length;
      const base = scores[i].reduce((sum, s, j) => sum + s * idf[j], 0);
      // 命中越多個不同的檢索詞越好（同時談到問題的幾個面向）
      return { chunk: p.chunk, score: base * (1 + 0.25 * Math.max(0, matched - 1)) * sectionWeight(p.chunk, purposes) };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);
}

export const sectionWeight = (c: Chunk, purposes: Purpose[]) =>
  purposes.length ? Math.max(...purposes.map((p) => purposeDef(p).sectionWeights[c.section] ?? 1)) : 1;

/** 先讓每篇文獻最多 PER_PAPER 段，還有空位再補；輸入要已經排好序 */
export function diversify(ranked: Ranked[], k: number): Ranked[] {
  const out: Ranked[] = [];
  const per = new Map<string, number>();
  const rest: Ranked[] = [];
  for (const r of ranked) {
    const c = per.get(r.chunk.paperId) ?? 0;
    if (c < PER_PAPER && out.length < k) {
      out.push(r);
      per.set(r.chunk.paperId, c + 1);
    } else rest.push(r);
  }
  for (const r of rest) if (out.length < k) out.push(r);
  return out.sort((a, b) => b.score - a.score);
}

export function rankChunks(chunks: Chunk[], terms: string[], purposes: Purpose[], k = 8): Ranked[] {
  return diversify(keywordRank(chunks, terms, purposes), k);
}

/** RRF（Reciprocal Rank Fusion）的常數：名次差距的影響程度，文獻上常用 60 */
export const RRF_K = 60;
/** 語意檢索取前幾名參與合併 */
export const SEMANTIC_TOP = 40;

/**
 * 混合檢索：關鍵字排名和語意排名用 RRF 合併（各自的名次換成 1/(60+名次) 相加），
 * 兩邊都排得前面的段落最優先；只有一邊找到的也有機會入選（例如用字不同但意思相近）。
 */
export function fuseRankings(keyword: Ranked[], semantic: Ranked[], k: number): Ranked[] {
  const fused = new Map<string, Ranked>();
  const add = (list: Ranked[]) =>
    list.forEach((r, i) => {
      const prev = fused.get(r.chunk.id);
      const s = 1 / (RRF_K + i + 1);
      fused.set(r.chunk.id, { chunk: r.chunk, score: (prev?.score ?? 0) + s });
    });
  add(keyword);
  add(semantic.slice(0, SEMANTIC_TOP));
  return diversify([...fused.values()].sort((a, b) => b.score - a.score), k);
}
