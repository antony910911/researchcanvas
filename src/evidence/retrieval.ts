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

export function rankChunks(chunks: Chunk[], terms: string[], purposes: Purpose[], k = 8): Ranked[] {
  const weight = (c: Chunk) =>
    purposes.length ? Math.max(...purposes.map((p) => purposeDef(p).sectionWeights[c.section] ?? 1)) : 1;
  const uniq = [...new Set(terms.map((t) => t.trim()).filter(Boolean))];
  const prepared = chunks.map((chunk) => ({ chunk, words: new Set(words(chunk.text)), lower: chunk.text.toLowerCase() }));
  const scores = prepared.map((p) => uniq.map((t) => termScore(p.words, p.lower, t)));
  // 稀有度：很多段都有的詞（例如主題本身）分數低，只有少數段落有的詞分數高
  const n = Math.max(1, prepared.length);
  const idf = uniq.map((_, j) => {
    const df = scores.filter((s) => s[j] > 0).length;
    return Math.log(1 + (n - df + 0.5) / (df + 0.5));
  });
  const ranked = prepared
    .map((p, i) => {
      const matched = scores[i].filter((s) => s > 0).length;
      const base = scores[i].reduce((sum, s, j) => sum + s * idf[j], 0);
      // 命中越多個不同的檢索詞越好（同時談到問題的幾個面向）
      return { chunk: p.chunk, score: base * (1 + 0.25 * Math.max(0, matched - 1)) * weight(p.chunk) };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);

  // 先讓每篇文獻最多 PER_PAPER 段，還有空位再補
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
