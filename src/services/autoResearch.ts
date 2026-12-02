// 問題引擎第二步：自動研究模式。
// 從選定的便利貼出發，反覆「在文獻池裡找答案 → 依答案提出追問 → 加到白板」，直到碰到使用者設定的上限或停止條件。
// 只用文獻池裡已有的文獻，不會自動檢索、不會自動把新文獻加進文獻池（加什麼文獻仍由使用者決定）。
// 每一步都算 AI 呼叫次數（以 modelRuns 為準），快用完預算就停，避免把 Gemini 免費額度一次用光。
import type { AIProvider } from '../ai/types';
import { db } from '../db/db';
import { updateQuestion } from '../db/repo';
import type { Answer, ID, Question } from '../domain/types';
import { addFollowUp, suggestFollowUps } from './questionEngine';
import { analyzeQuestion } from './questionService';

export interface AutoLimits {
  /** 往下追幾層（起點是第 0 層） */
  maxDepth: number;
  /** 最多新增幾張便利貼 */
  maxNewNotes: number;
  /** 最多用幾次 AI */
  maxAICalls: number;
  /** 每張便利貼最多長出幾個追問 */
  branch: number;
}

export const DEFAULT_LIMITS: AutoLimits = { maxDepth: 2, maxNewNotes: 6, maxAICalls: 20, branch: 2 };

/** 每一步大約用幾次 AI：找答案 1–3 次（萃取關鍵字、回答、必要時判斷支持度），追問 1 次 */
export const COST = { answer: 3, followUp: 1 };

export type StopReason = 'done' | 'budget' | 'max_notes' | 'cancelled' | 'errors';
export const STOP_TEXT: Record<StopReason, string> = {
  done: '沒有可以再往下追的問題了（已到最深層、文獻池回答不了，或追問都重複）',
  budget: '快用完這次設定的 AI 次數',
  max_notes: '已新增到設定的便利貼上限，剩下的問題也都回答完了',
  cancelled: '你按了停止',
  errors: '連續出錯（常見是 AI 額度用完），先停下來',
};

export interface AutoStep {
  questionId: ID;
  text: string;
  depth: number;
  kind: 'answered' | 'insufficient' | 'followed' | 'skipped' | 'error';
  detail: string;
}

export interface AutoReport {
  stop: StopReason;
  steps: AutoStep[];
  newNoteIds: ID[];
  aiCalls: number;
}

const answerUsable = (a: Answer | undefined) => !!a && a.claims.some((c) => c.status === 'ok');

/** 這張便利貼是否需要（重新）找答案：沒有答案、問題改過、或文獻池更新過 */
async function needsAnswer(q: Question, poolVersion: number): Promise<boolean> {
  if (!q.latestAnswerId) return true;
  const a = await db.answers.get(q.latestAnswerId);
  return !a || a.poolVersion < poolVersion;
}

export async function autoResearch(
  provider: AIProvider,
  projectId: ID,
  startIds: ID[],
  limits: AutoLimits = DEFAULT_LIMITS,
  opts: { signal?: { cancelled: boolean }; onStep?: (s: AutoStep, aiCalls: number) => void; onStatus?: (s: string) => void } = {},
): Promise<AutoReport> {
  const t0 = Date.now();
  const calls = () => db.modelRuns.where('projectId').equals(projectId).filter((r) => r.at >= t0).count();
  const steps: AutoStep[] = [];
  const newNoteIds: ID[] = [];
  const queue: { id: ID; depth: number }[] = startIds.map((id) => ({ id, depth: 0 }));
  const seen = new Set<ID>();
  let errorsInRow = 0;
  let hitMaxNotes = false;
  let stop: StopReason = 'done';
  const log = async (s: AutoStep) => {
    steps.push(s);
    opts.onStep?.(s, await calls());
  };

  while (queue.length) {
    if (opts.signal?.cancelled) { stop = 'cancelled'; break; }
    const { id, depth } = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const q = await db.questions.get(id);
    if (!q || !q.text.trim() || q.explore === 'dropped') continue;
    const project = await db.projects.get(projectId);
    const used = await calls();

    // 1) 找答案
    let answer: Answer | undefined = q.latestAnswerId ? await db.answers.get(q.latestAnswerId) : undefined;
    if (await needsAnswer(q, project?.currentPoolVersion ?? 1)) {
      if (used + COST.answer > limits.maxAICalls) { stop = 'budget'; break; }
      opts.onStatus?.(`在文獻池找答案：${q.text}`);
      try {
        answer = await analyzeQuestion(provider, id);
        errorsInRow = 0;
      } catch (e) {
        errorsInRow++;
        await log({ questionId: id, text: q.text, depth, kind: 'error', detail: (e as Error).message });
        if (errorsInRow >= 2) { stop = 'errors'; break; }
        continue;
      }
    }
    if (opts.signal?.cancelled) { stop = 'cancelled'; break; }

    // 2) 標記探索狀態（只改「尚未探索」的，使用者標過的不動）。AI 的答案一律標「待驗證」，要人看過原文才算確認
    const usable = answerUsable(answer);
    const fresh = await db.questions.get(id);
    if (fresh && (fresh.explore ?? 'open') === 'open') await updateQuestion(id, { explore: usable ? 'to_verify' : 'insufficient' });
    if (!usable) {
      await log({ questionId: id, text: q.text, depth, kind: 'insufficient', detail: '文獻池回答不了，停在這裡（可以用「為這張補檢索」加文獻）' });
      continue;
    }
    const ok = answer!.claims.filter((c) => c.status === 'ok').length;
    const base = `${ok} 個有證據的結論`;
    const answered = () => log({ questionId: id, text: q.text, depth, kind: 'answered', detail: base });

    // 3) 追問
    if (depth >= limits.maxDepth) { await answered(); continue; }
    if (newNoteIds.length >= limits.maxNewNotes) { hitMaxNotes = true; await answered(); continue; }
    const cached = fresh?.followUps?.answerId === answer!.id;
    if (!cached && (await calls()) + COST.followUp > limits.maxAICalls) { await answered(); stop = 'budget'; break; }
    opts.onStatus?.(`提出追問：${q.text}`);
    let items;
    try {
      items = await suggestFollowUps(provider, id);
      errorsInRow = 0;
    } catch (e) {
      errorsInRow++;
      await log({ questionId: id, text: q.text, depth, kind: 'error', detail: `${base}；追問失敗：${(e as Error).message}` });
      if (errorsInRow >= 2) { stop = 'errors'; break; }
      continue;
    }
    const existing = new Set((await db.questions.where('projectId').equals(projectId).toArray()).map((x) => x.text.trim()));
    const picks = items.filter((s) => !existing.has(s.text.trim())).slice(0, Math.min(limits.branch, limits.maxNewNotes - newNoteIds.length));
    for (const s of picks) {
      const child = await addFollowUp(id, s, { by: 'ai_auto', isMock: fresh?.followUps?.isMock ?? provider.isMock, label: '自動追問' });
      newNoteIds.push(child.id);
      queue.push({ id: child.id, depth: depth + 1 });
    }
    await log({ questionId: id, text: q.text, depth, kind: picks.length ? 'followed' : 'skipped', detail: picks.length ? `${base}，新增 ${picks.length} 個追問` : `${base}；追問都和白板上的重複` });
  }
  if (stop === 'done' && hitMaxNotes) stop = 'max_notes';
  return { stop, steps, newNoteIds, aiCalls: await calls() };
}
