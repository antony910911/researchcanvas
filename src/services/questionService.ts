import type { AIProvider, AnswerOutput, ClassifyOutput, ExtractKeywordsOutput } from '../ai/types';
import { validateAnswer, validateClassify, validateKeywords } from '../ai/validate';
import { db } from '../db/db';
import { poolChunks, saveAnswer, updateQuestion } from '../db/repo';
import type { Answer, ID, PurposeTag } from '../domain/types';
import { LOCAL_OWNER, uid } from '../domain/types';
import { applyEvidenceGate } from '../evidence/gate';
import { getAISettings } from '../ai/settings';
import { retrievePassages } from '../evidence/hybrid';
import { checkClaimSupport } from '../evidence/support';
import { runAI } from './ai';

/** 回答一個問題時給 AI 看幾段原文 */
export const ANSWER_PASSAGES = 12;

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

  // 問題文字沒改過就沿用上次的檢索關鍵字，少一次 AI 呼叫（重新對應文獻時快一倍）
  const reuse = q.keywords.length > 0 && q.keywordsFor === q.text && q.keywordsMock === provider.isMock;
  const terms = reuse
    ? q.keywords
    : await runAI<ExtractKeywordsOutput>(provider, q.projectId, {
        task: 'extract_keywords',
        input: { text: q.text },
        validate: validateKeywords,
      }).then((kw) => [...kw.data.concepts, ...kw.data.synonyms]);

  const { chunks, papers } = await poolChunks(q.projectId, version);
  const purposes = q.purposes.map((p) => p.purpose);
  const { ranked, mode, note } = await retrievePassages(chunks, terms, purposes, q.text, ANSWER_PASSAGES);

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

  // 支持度判斷（L3）：只在真實模型、而且設定沒有關掉時做
  let supportCheck: Answer['supportCheck'] = null;
  if (!provider.isMock && getAISettings().checkSupport !== false) {
    const s = await checkClaimSupport(provider, q.projectId, gated.claims, gated.evidence, new Map(chunks.map((c) => [c.id, c])));
    gated.claims = s.claims;
    supportCheck = s.supportCheck;
  }

  const answer: Answer = {
    id: uid(),
    ownerId: LOCAL_OWNER,
    questionId,
    poolVersion: version,
    provider: res.provider,
    model: res.model,
    isMock: res.isMock,
    retrievalQuery: terms,
    questionText: q.text,
    retrievalMode: mode,
    retrievalNote: note,
    supportCheck,
    chunkCount: chunks.length,
    passages: ranked.map((r) => ({ chunkId: r.chunk.id, textHash: r.chunk.textHash })),
    ...gated,
    limitations: res.data.limitations,
    gaps: res.data.gaps,
    createdAt: Date.now(),
  };
  await saveAnswer(answer);
  const needsCheck = answer.claims.some((c) => c.status !== 'ok');
  await updateQuestion(questionId, {
    keywords: terms,
    keywordsFor: q.text,
    keywordsMock: provider.isMock,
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

/** 哪些便利貼需要（重新）在文獻池中找答案：還沒回答過，或答案用的是舊版文獻池 */
export async function notesNeedingAnswer(projectId: ID): Promise<{ todo: ID[]; total: number }> {
  const project = await db.projects.get(projectId);
  const qs = (await db.questions.where('projectId').equals(projectId).toArray()).filter((q) => q.text.trim());
  const latest = await db.answers.bulkGet(qs.map((q) => q.latestAnswerId ?? ''));
  const todo = qs.filter((_q, i) => !latest[i] || latest[i]!.poolVersion < (project?.currentPoolVersion ?? 1)).map((q) => q.id);
  return { todo, total: qs.length };
}

/**
 * 一次讓多張便利貼在文獻池中檢索並回答（依序執行，避免超過免費額度）。
 * 單張失敗不會中斷其他張，最後回報失敗的數量。
 */
export async function answerMany(
  provider: AIProvider,
  questionIds: ID[],
  onProgress?: (done: number, total: number) => void,
  signal?: { cancelled: boolean },
): Promise<{ ok: number; failed: { id: ID; error: string }[] }> {
  let ok = 0;
  const failed: { id: ID; error: string }[] = [];
  for (let i = 0; i < questionIds.length; i++) {
    if (signal?.cancelled) break;
    onProgress?.(i, questionIds.length);
    try {
      await analyzeQuestion(provider, questionIds[i]);
      ok++;
    } catch (e) {
      failed.push({ id: questionIds[i], error: (e as Error).message });
    }
  }
  onProgress?.(questionIds.length, questionIds.length);
  return { ok, failed };
}
