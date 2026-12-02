// 在引用文獻的原文中，找出與 ChatGPT 主張最相關的段落。
// Mock：只做字面相關度比對，只能指出「原文哪裡在談同一件事」，不能證明原文支持該主張。
// 真實模型（Gemini / Ollama）：再請模型判斷前幾段是否支持主張；引文仍須通過證據閘門。兩者都需人工確認。
import type { AIProvider, ExtractKeywordsOutput, JudgeOutput } from '../ai/types';
import { validateJudge, validateKeywords } from '../ai/validate';
import { db } from '../db/db';
import type { Chunk, ClaimJudgement, Evidence, ImportedClaim, ImportedRef, Paper } from '../domain/types';
import { applyEvidenceGate } from '../evidence/gate';
import { rankChunks } from '../evidence/retrieval';
import { runAI } from '../services/ai';
import { termHits, tokenize } from '../sources/text';
import { splitSentences } from './claims';

/** 相關度門檻：低於此值視為「原文未見相關段落」 */
export const MATCH_THRESHOLD = 0.3;

const FOUND = new Set(['verified', 'mismatch']);

/** 送給模型判斷的段落數與每段長度上限（控制免費額度用量） */
export const JUDGE_PASSAGES = 3;
const PASSAGE_MAX = 2500;

function literalTerms(text: string): string[] {
  const numbers = text.match(/\d+(?:\.\d+)?/g) ?? [];
  const english = tokenize(text).filter((t) => /^[a-z][a-z0-9-]{2,}$/.test(t));
  return [...english, ...numbers];
}

async function claimTerms(provider: AIProvider, projectId: string, text: string): Promise<string[]> {
  const kw = await runAI<ExtractKeywordsOutput>(provider, projectId, { task: 'extract_keywords', input: { text }, validate: validateKeywords });
  return [...new Set([...kw.data.concepts, ...kw.data.synonyms, ...literalTerms(text)].map((t) => t.toLowerCase()))];
}

type GateCtx = Parameters<typeof applyEvidenceGate>[1];
const gate = (ctx: GateCtx, chunkId: string, quote: string): Evidence =>
  applyEvidenceGate({ evidence: [{ chunkId, quote }], claims: [], measurements: [], limitations: [], gaps: [] }, ctx).evidence[0];
const passageVerdict = (ev: Evidence): ImportedClaim['verdict'] => (ev.textScope === 'full_text' ? 'passage_full_text' : 'passage_abstract');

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
  const ctx: GateCtx = { poolChunks: new Map(chunks.map((c) => [c.id, c])), papers: new Map(papers.map((p) => [p.id, p])) };

  // 關鍵字：真實模型失敗時改用字面詞彙，並把錯誤記在 judgement（不靜默）
  let terms: string[];
  let aiError: string | undefined;
  try {
    terms = await claimTerms(provider, projectId, claim.text);
  } catch (e) {
    if (provider.isMock) throw e;
    aiError = (e as Error).message;
    terms = [...new Set(literalTerms(claim.text).map((t) => t.toLowerCase()))];
  }
  const ranked = terms.length ? rankChunks(chunks, terms, [], JUDGE_PASSAGES) : [];

  // ---- 字面比對結果（Mock 的最終結果；真實模型的備援） ----
  const lexical = (): ImportedClaim => {
    const top = ranked[0];
    if (!top) return { ...base, scope, verdict: 'no_passage' };
    const { quote, hits } = bestSentence(top.chunk, terms);
    const chunkScore = Math.min(1, termHits(top.chunk.text, terms) / terms.length);
    const ev = gate(ctx, top.chunk.id, quote);
    const matchScore = Math.round(Math.max(chunkScore, hits / terms.length) * 100) / 100;
    if (ev.verification !== 'verified_quote' || matchScore < MATCH_THRESHOLD) {
      return { ...base, scope, verdict: 'no_passage', evidence: ev.verification === 'verified_quote' ? ev : null, matchScore };
    }
    return { ...base, scope, verdict: passageVerdict(ev), evidence: ev, matchScore };
  };

  if (provider.isMock) return lexical();
  const failed = (error: string): ImportedClaim => ({
    ...lexical(),
    judgement: { verdict: null, rationale: '', provider: provider.id, model: '', error },
  });
  if (aiError) return failed(aiError);

  // ---- 真實模型判斷：字面最相關的幾段；完全沒有字面重疊時改給摘要（主張可能是中文） ----
  const passages = ranked.length
    ? ranked.map((r) => r.chunk)
    : chunks.filter((c) => c.section === 'abstract').slice(0, JUDGE_PASSAGES);
  if (!passages.length) return { ...base, scope, verdict: 'no_passage' };

  let judged: { data: JudgeOutput; provider: string; model: string };
  try {
    judged = await runAI<JudgeOutput>(provider, projectId, {
      task: 'judge_support',
      input: {
        claim: claim.text,
        passages: passages.map((c) => ({ chunkId: c.id, section: c.section, text: c.text.slice(0, PASSAGE_MAX) })),
      },
      validate: validateJudge,
    });
  } catch (e) {
    return failed((e as Error).message);
  }
  const j = judged.data;
  const judgement: ClaimJudgement = { verdict: j.verdict, rationale: j.rationale, provider: judged.provider, model: judged.model };
  const lex = lexical();
  const matchScore = lex.matchScore;
  if (j.verdict === 'unrelated') return { ...base, scope, verdict: 'no_passage', matchScore, judgement };

  // 模型指定的段落必須是剛才送出的候選段落；引文必須逐字存在
  const chunk = passages.find((c) => c.id === j.chunkId) ?? passages[0];
  let ev = j.quote ? gate(ctx, chunk.id, j.quote) : null;
  if (!ev || ev.verification !== 'verified_quote') {
    judgement.quoteReplaced = true;
    ev = gate(ctx, chunk.id, bestSentence(chunk, terms).quote);
  }
  if (ev.verification !== 'verified_quote') return { ...base, scope, verdict: 'no_passage', matchScore, judgement };
  return { ...base, scope, verdict: j.verdict === 'contradicts' ? 'contradicted' : passageVerdict(ev), evidence: ev, matchScore, judgement };
}
