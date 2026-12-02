// 在引用文獻的原文中，找出與 ChatGPT 主張最相關的段落。
// 注意：這是字面相關度比對，只能指出「原文哪裡在談同一件事」，不能證明原文支持該主張 → 一律需人工確認。
import type { AIProvider, ExtractKeywordsOutput } from '../ai/types';
import { validateKeywords } from '../ai/validate';
import { db } from '../db/db';
import type { Chunk, ImportedClaim, ImportedRef, Paper } from '../domain/types';
import { applyEvidenceGate } from '../evidence/gate';
import { rankChunks } from '../evidence/retrieval';
import { runAI } from '../services/ai';
import { termHits, tokenize } from '../sources/text';
import { splitSentences } from './claims';

/** 相關度門檻：低於此值視為「原文未見相關段落」 */
export const MATCH_THRESHOLD = 0.3;

const FOUND = new Set(['verified', 'mismatch']);

async function claimTerms(provider: AIProvider, projectId: string, text: string): Promise<string[]> {
  const kw = await runAI<ExtractKeywordsOutput>(provider, projectId, { task: 'extract_keywords', input: { text }, validate: validateKeywords });
  const numbers = text.match(/\d+(?:\.\d+)?/g) ?? [];
  const english = tokenize(text).filter((t) => /^[a-z][a-z0-9-]{2,}$/.test(t));
  return [...new Set([...kw.data.concepts, ...kw.data.synonyms, ...english, ...numbers].map((t) => t.toLowerCase()))];
}

function bestSentence(chunk: Chunk, terms: string[]): { quote: string; hits: number } {
  const sentences = splitSentences(chunk.text);
  let best = sentences[0] ?? chunk.text;
  let hits = -1;
  for (const s of sentences) {
    const h = termHits(s, terms);
    if (h > hits) [best, hits] = [s, h];
  }
  return { quote: best, hits: Math.max(hits, 0) };
}

export async function checkClaim(
  provider: AIProvider,
  projectId: string,
  claim: Pick<ImportedClaim, 'id' | 'text' | 'refIds'>,
  answerRefs: ImportedRef[],
): Promise<ImportedClaim> {
  const base = { ...claim, evidence: null, matchScore: 0 };
  const cited = claim.refIds.length > 0;
  const candidates = cited ? answerRefs.filter((r) => claim.refIds.includes(r.id)) : answerRefs;
  const scope: ImportedClaim['scope'] = cited ? 'cited' : candidates.length ? 'answer' : 'none';
  if (!candidates.length) return { ...base, scope, verdict: 'no_citation' };
  const paperIds = [...new Set(candidates.filter((r) => FOUND.has(r.status) && r.paperId).map((r) => r.paperId!))];
  if (!paperIds.length) return { ...base, scope, verdict: 'refs_not_found' };

  const chunks = await db.chunks.where('paperId').anyOf(paperIds).toArray();
  const papers = (await db.papers.bulkGet(paperIds)).filter((p): p is Paper => !!p);
  const terms = await claimTerms(provider, projectId, claim.text);
  const [top] = rankChunks(chunks, terms, [], 1);
  if (!top || !terms.length) return { ...base, scope, verdict: 'no_passage' };

  const { quote, hits } = bestSentence(top.chunk, terms);
  const chunkScore = Math.min(1, termHits(top.chunk.text, terms) / terms.length);
  const gated = applyEvidenceGate(
    { evidence: [{ chunkId: top.chunk.id, quote }], claims: [], measurements: [], limitations: [], gaps: [] },
    { poolChunks: new Map(chunks.map((c) => [c.id, c])), papers: new Map(papers.map((p) => [p.id, p])) },
  );
  const ev = gated.evidence[0];
  const matchScore = Math.round(Math.max(chunkScore, hits / terms.length) * 100) / 100;
  if (ev.verification !== 'verified_quote' || matchScore < MATCH_THRESHOLD) {
    return { ...base, scope, verdict: 'no_passage', evidence: ev.verification === 'verified_quote' ? ev : null, matchScore };
  }
  return { ...base, scope, verdict: ev.textScope === 'full_text' ? 'passage_full_text' : 'passage_abstract', evidence: ev, matchScore };
}
