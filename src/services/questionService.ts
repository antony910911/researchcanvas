import type { AIProvider, AnswerOutput, ClassifyOutput, ExtractKeywordsOutput } from '../ai/types';
import { validateAnswer, validateClassify, validateKeywords } from '../ai/validate';
import { db } from '../db/db';
import { poolChunks, saveAnswer, updateQuestion } from '../db/repo';
import type { Answer, ID, PurposeTag } from '../domain/types';
import { LOCAL_OWNER, uid } from '../domain/types';
import { applyEvidenceGate } from '../evidence/gate';
import { rankChunks } from '../evidence/retrieval';
import { runAI } from './ai';

/**
 * 單張問題便利貼的完整流程：
 * 萃取關鍵字 → 在「目前文獻池版本」內二次檢索 → 生成結構化回答 → 證據安全閘門 → 存成新答案版本
 */
export async function analyzeQuestion(provider: AIProvider, questionId: ID): Promise<Answer> {
  const q = await db.questions.get(questionId);
  if (!q) throw new Error('找不到問題');
  const project = await db.projects.get(q.projectId);
  if (!project) throw new Error('找不到專案');
  const version = project.currentPoolVersion;

  const kw = await runAI<ExtractKeywordsOutput>(provider, q.projectId, {
    task: 'extract_keywords',
    input: { text: q.text },
    validate: validateKeywords,
  });
  const terms = [...kw.data.concepts, ...kw.data.synonyms];

  const { chunks, papers } = await poolChunks(q.projectId, version);
  const purposes = q.purposes.map((p) => p.purpose);
  const ranked = rankChunks(chunks, terms, purposes, 8);

  const res = await runAI<AnswerOutput>(provider, q.projectId, {
    task: 'answer_question',
    input: {
      question: q.text,
      keywords: terms,
      purposes,
      passages: ranked.map((r) => ({ chunkId: r.chunk.id, section: r.chunk.section, text: r.chunk.text })),
    },
    validate: validateAnswer,
  });

  const gated = applyEvidenceGate(res.data, {
    poolChunks: new Map(chunks.map((c) => [c.id, c])),
    papers: new Map(papers.map((p) => [p.id, p])),
  });

  const answer: Answer = {
    id: uid(),
    ownerId: LOCAL_OWNER,
    questionId,
    poolVersion: version,
    provider: res.provider,
    model: res.model,
    isMock: res.isMock,
    retrievalQuery: terms,
    ...gated,
    limitations: res.data.limitations,
    gaps: res.data.gaps,
    createdAt: Date.now(),
  };
  await saveAnswer(answer);
  const needsCheck = answer.claims.some((c) => c.status !== 'ok');
  await updateQuestion(questionId, {
    keywords: terms,
    reviewStatus: q.reviewStatus === 'verified' ? 'needs_check' : needsCheck ? 'needs_check' : 'in_review',
  });
  return answer;
}

/** 依 AI 建議更新目的標籤：保留使用者手動設定，只替換先前的 AI 建議 */
export function mergePurposes(current: PurposeTag[], suggested: ClassifyOutput['purposes'], isMock: boolean): PurposeTag[] {
  // 使用者手動調整過目的（UI 會把該卡所有標籤轉為 user），AI 不再覆寫
  if (current.some((t) => t.source === 'user')) return current;
  return suggested.map((p) => ({ purpose: p, source: 'ai' as const, isMock }));
}

/** 縱觀整個白板：為每張便利貼歸納研究目的 */
export async function classifyAll(provider: AIProvider, projectId: ID): Promise<number> {
  const qs = await db.questions.where('projectId').equals(projectId).toArray();
  let n = 0;
  for (const q of qs) {
    if (!q.text.trim()) continue;
    const res = await runAI<ClassifyOutput>(provider, projectId, {
      task: 'classify_purpose',
      input: { question: q.text },
      validate: validateClassify,
    });
    await updateQuestion(q.id, { purposes: mergePurposes(q.purposes, res.data.purposes, res.isMock) });
    n++;
  }
  return n;
}
