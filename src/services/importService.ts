// ChatGPT 對話匯入流程：
// 解析 → 每輪問答一張便利貼 → 抽出引用 → 查資料庫核實文獻 → 找到的文獻加入文獻池並取全文 → 在原文中找對應段落
import type { AIProvider } from '../ai/types';
import { db } from '../db/db';
import { addEdge, addToPool, createQuestion, updateQuestion, upsertSourceResults } from '../db/repo';
import type { ChatImport, ID, ImportCheck, ImportedRef, Question } from '../domain/types';
import { LOCAL_OWNER, uid } from '../domain/types';
import { type Conversation, pairTurns } from '../import/chatgpt';
import type { ParsedRef } from '../import/citations';
import { checkClaim } from '../import/claimCheck';
import { splitAnswer } from '../import/claims';
import { verifyReference, type RefCheck } from '../import/verify';
import { fetchFullTextForPool } from './fulltextService';

export interface ImportProgress {
  stage: string;
  done: number;
  total: number;
}

export interface ImportSummary {
  questions: number;
  refs: Record<ImportedRef['status'], number>;
  claims: number;
  questionIds: ID[];
}

const refKey = (r: ParsedRef) =>
  r.doi ? 'doi:' + r.doi : r.pmid ? 'pmid:' + r.pmid : r.pmcid ? 'pmc:' + r.pmcid : r.title ? 't:' + r.title.toLowerCase() : 'raw:' + r.raw;

/** 預覽：不連網，只顯示會建立幾張卡、抽到幾筆引用 */
export function previewConversation(c: Conversation) {
  const pairs = pairTurns(c).filter((p) => p.answer.trim());
  const split = pairs.map((p) => splitAnswer(p.answer));
  return {
    pairs: pairs.length,
    claims: split.reduce((n, s) => n + s.claims.length, 0),
    refs: split.reduce((n, s) => n + s.refs.length, 0),
    sampleRefs: split.flatMap((s) => s.refs).slice(0, 8),
  };
}

export async function importConversation(
  provider: AIProvider,
  projectId: ID,
  conv: Conversation,
  format: ChatImport['format'],
  rawText: string,
  onProgress: (p: ImportProgress) => void = () => {},
): Promise<ImportSummary> {
  const now = Date.now();
  const imp: ChatImport = {
    id: uid(), ownerId: LOCAL_OWNER, createdAt: now, updatedAt: now,
    projectId, source: 'chatgpt', format, title: conv.title, rawText, conversationCreatedAt: conv.createdAt,
  };
  await db.imports.add(imp);

  // 1. 拆成便利貼（放在現有卡片右側，由上往下）
  onProgress({ stage: '拆解對話', done: 0, total: 1 });
  const existing = await db.questions.where('projectId').equals(projectId).toArray();
  const x0 = existing.length ? Math.max(...existing.map((q) => q.x)) + 340 : 0;
  const y0 = existing.length ? Math.min(...existing.map((q) => q.y)) : 0;
  const pairs = pairTurns(conv).filter((p) => p.answer.trim());
  const cards: { q: Question; check: ImportCheck }[] = [];
  for (const [i, p] of pairs.entries()) {
    const { claims, refs } = splitAnswer(p.answer);
    const check: ImportCheck = {
      importId: imp.id,
      pairIndex: i,
      answerText: p.answer,
      splitMethod: 'rules',
      refs: refs.map((r) => ({ ...r, status: 'pending', foundIn: null, diffs: [], note: '', paperId: null })),
      claims: claims.map((c) => ({ ...c, scope: 'none', verdict: 'pending', evidence: null, matchScore: 0 })),
      checkedAt: null,
    };
    const text = p.question.trim() || '（ChatGPT 回答，未附原始問題，請補上）';
    const q = await createQuestion(projectId, text.length > 400 ? text.slice(0, 400) + '…' : text, x0, y0 + i * 220);
    await updateQuestion(q.id, { importCheck: check, userNotes: '' });
    if (cards.length) await addEdge(projectId, cards[cards.length - 1].q.id, q.id, '');
    cards.push({ q, check });
  }

  // 2. 核實文獻（同一筆引用只查一次）
  const unique = new Map<string, ParsedRef>();
  for (const { check } of cards) for (const r of check.refs) if (!unique.has(refKey(r))) unique.set(refKey(r), r);
  const results = new Map<string, RefCheck>();
  let n = 0;
  for (const [k, r] of unique) {
    onProgress({ stage: '核實文獻是否存在', done: n++, total: unique.size });
    results.set(k, await verifyReference(r));
  }

  // 3. 找到的文獻加入文獻池
  const found = [...results.entries()].filter(([, c]) => c.result);
  const paperIdByKey = new Map<string, ID>();
  if (found.length) {
    const ids = await upsertSourceResults(found.map(([, c]) => c.result!));
    found.forEach(([k], i) => paperIdByKey.set(k, ids[i]));
    await addToPool(projectId, [...new Set(ids)]);
    const project = await db.projects.get(projectId);
    await fetchFullTextForPool(projectId, project!.currentPoolVersion, (d, t) => onProgress({ stage: '取得開放全文', done: d, total: t }), [...new Set(ids)]);
  }

  // 4. 在原文中找對應段落
  const totalClaims = cards.reduce((s, c) => s + c.check.claims.length, 0);
  let doneClaims = 0;
  const summary: ImportSummary = {
    questions: cards.length,
    refs: { pending: 0, verified: 0, mismatch: 0, not_found: 0, unverifiable: 0, error: 0 },
    claims: totalClaims,
    questionIds: cards.map((c) => c.q.id),
  };
  for (const { q, check } of cards) {
    check.refs = check.refs.map((r) => {
      const c = results.get(refKey(r))!;
      summary.refs[c.status]++;
      return { ...r, status: c.status, foundIn: c.foundIn, diffs: c.diffs, note: c.note, paperId: paperIdByKey.get(refKey(r)) ?? null };
    });
    const claims = [];
    for (const c of check.claims) {
      onProgress({ stage: '在原文中比對主張', done: doneClaims++, total: totalClaims });
      claims.push(await checkClaim(provider, projectId, c, check.refs));
    }
    check.claims = claims;
    check.checkedAt = Date.now();
    const risky = check.refs.some((r) => r.status === 'not_found' || r.status === 'mismatch');
    await updateQuestion(q.id, { importCheck: check, reviewStatus: risky ? 'needs_check' : 'unreviewed' });
  }
  onProgress({ stage: '完成', done: 1, total: 1 });
  return summary;
}
