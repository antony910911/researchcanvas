// 問題引擎（Question Engine）第一步：
// 1. 第一輪問題：主題＋研究目的 → （文獻池是空的就先初步檢索）→ AI 依四種研究目的提出問題草稿，使用者勾選、修改後才放上白板。
// 2. 追問：一張便利貼有答案後，AI 依答案提出 2–3 個追問，使用者選了才加入，並從原便利貼連一條線過去。
// 省 AI 額度：第一輪＝1 次（文獻池空的時候再加 1 次組檢索式）；追問＝每個答案 1 次，結果記在便利貼上沿用。
import type { AIProvider, FollowUpOutput, ProposeOutput, ReviewItem, ReviewOutput } from '../ai/types';
import { validateFollowUp, validatePropose, validateReview } from '../ai/validate';
import { db } from '../db/db';
import { addEdge, addToPool, createQuestion, poolPaperIds, updateProject, updateQuestion } from '../db/repo';
import { PURPOSES } from '../domain/purposes';
import { REVIEWER_BY_ID, REVIEWER_IDS, type ReviewerId } from '../domain/reviewers';
import type { ID, Paper, Purpose, Question, QuestionSuggestion } from '../domain/types';
import type { LiteratureSource } from '../sources/types';
import { runAI } from './ai';
import { runSearch, suggestQuery } from './searchService';

/** 每種研究目的的便利貼顏色（和設計稿一致：藍、綠、金、紫） */
export const PURPOSE_NOTE_COLOR: Record<Purpose, string> = {
  map: '#2b5fae',
  method: '#1f7a3d',
  number: '#8f7d1c',
  gap: '#5b4f99',
};

const NO_FILTERS = { yearFrom: null, yearTo: null, studyTypes: [], include: '', exclude: '' };
/** 給 AI 看的文獻數與每篇摘要長度（控制輸入量） */
const MAX_PAPERS = 20;
const SNIPPET = 220;

export interface FirstRoundDraft {
  questions: QuestionSuggestion[];
  isMock: boolean;
  /** 依據了幾篇文獻的標題與摘要 */
  paperCount: number;
  /** 這次有沒有先做初步檢索、加入幾篇 */
  searched: number | null;
}

/**
 * 產生第一輪問題草稿（還不放上白板）。
 * 文獻池是空的而且 searchIfEmpty 時，先用主題檢索一次並把結果加入文獻池。
 */
export async function draftFirstRound(
  provider: AIProvider,
  projectId: ID,
  opts: { topic: string; aim: string; searchIfEmpty: boolean; source: LiteratureSource; limit?: number; onStep?: (s: string) => void },
): Promise<FirstRoundDraft> {
  const project = await db.projects.get(projectId);
  if (!project) throw new Error('找不到專案');
  const topic = opts.topic.trim();
  if (!topic) throw new Error('請先寫研究主題');
  await updateProject(projectId, { topic, aim: opts.aim.trim() || undefined });

  let ids = await poolPaperIds(projectId, project.currentPoolVersion);
  let searched: number | null = null;
  if (!ids.length && opts.searchIfEmpty) {
    opts.onStep?.('組檢索式…');
    const kw = await suggestQuery(provider, projectId, topic);
    opts.onStep?.('初步檢索 PubMed／Europe PMC／OpenAlex…');
    const { paperIds } = await runSearch(opts.source, projectId, `［問題引擎］${topic}`, kw.data, NO_FILTERS, opts.limit ?? 15);
    if (paperIds.length) await addToPool(projectId, paperIds);
    searched = paperIds.length;
    const p2 = await db.projects.get(projectId);
    ids = await poolPaperIds(projectId, p2!.currentPoolVersion);
  }
  const papers = (await db.papers.bulkGet(ids)).filter((p): p is Paper => !!p).slice(0, MAX_PAPERS);
  const existing = (await db.questions.where('projectId').equals(projectId).toArray()).map((q) => q.text).filter(Boolean);

  opts.onStep?.('AI 提出第一輪問題…');
  const res = await runAI<ProposeOutput>(provider, projectId, {
    task: 'propose_questions',
    input: {
      topic,
      aim: opts.aim.trim(),
      papers: papers.map((p) => ({ title: p.title, year: p.year, snippet: p.abstract.slice(0, SNIPPET) })),
      existing,
    },
    validate: validatePropose,
  });
  const order = PURPOSES.map((p) => p.id);
  const questions = [...res.data.questions].sort((a, b) => order.indexOf(a.purpose) - order.indexOf(b.purpose));
  return { questions, isMock: res.isMock, paperCount: papers.length, searched };
}

const COL_W = 320;
const ROW_H = 190;

/** 把勾選的問題放上白板：依研究目的排成四欄，放在現有便利貼下方（呼叫端用 undoable 包起來） */
export async function placeFirstRound(projectId: ID, picked: QuestionSuggestion[], isMock: boolean): Promise<ID[]> {
  const existing = await db.questions.where('projectId').equals(projectId).toArray();
  const top = existing.length ? Math.max(...existing.map((q) => q.y + (q.h ?? 140))) + 120 : 0;
  const rows = new Map<Purpose, number>();
  const ids: ID[] = [];
  for (const s of picked) {
    const col = PURPOSES.findIndex((p) => p.id === s.purpose);
    const row = rows.get(s.purpose) ?? 0;
    rows.set(s.purpose, row + 1);
    const q = await createQuestion(projectId, s.text.trim(), col * COL_W, top + row * ROW_H, PURPOSE_NOTE_COLOR[s.purpose]);
    await updateQuestion(q.id, {
      purposes: [{ purpose: s.purpose, source: 'ai', isMock }],
      explore: 'open',
      origin: { by: 'ai_first_round', why: s.why, isMock },
    });
    ids.push(q.id);
  }
  return ids;
}

/** 依目前答案產生追問（同一個答案只問一次 AI，結果存在便利貼上） */
export async function suggestFollowUps(provider: AIProvider, questionId: ID, force = false): Promise<QuestionSuggestion[]> {
  const q = await db.questions.get(questionId);
  if (!q) throw new Error('找不到便利貼');
  if (!q.latestAnswerId) throw new Error('這張便利貼還沒有答案，先按「池內二次檢索並回答」');
  if (!force && q.followUps?.answerId === q.latestAnswerId) return q.followUps.items;
  const answer = await db.answers.get(q.latestAnswerId);
  if (!answer) throw new Error('找不到答案');
  const project = await db.projects.get(q.projectId);
  const existing = (await db.questions.where('projectId').equals(q.projectId).toArray()).map((x) => x.text).filter(Boolean);
  const res = await runAI<FollowUpOutput>(provider, q.projectId, {
    task: 'follow_up',
    input: {
      topic: project?.topic ?? '',
      question: q.text,
      claims: answer.claims.map((c) => ({ text: c.text, kind: c.kind, status: c.status })),
      gaps: [...answer.gaps, ...answer.limitations].slice(0, 8),
      existing,
      // 換一批：AI 設定成每次輸出一樣（temperature 0），所以要明確告訴它避開看過的建議，否則會原樣再給一次
      avoid: force && q.followUps?.answerId === answer.id ? [...(q.followUps.seen ?? []), ...q.followUps.items.map((x) => x.text)].slice(-15) : undefined,
    },
    validate: validateFollowUp,
  });
  const seen = force && q.followUps?.answerId === answer.id ? [...(q.followUps.seen ?? []), ...q.followUps.items.map((x) => x.text)].slice(-15) : [];
  await updateQuestion(q.id, { followUps: { answerId: answer.id, items: res.data.questions, isMock: res.isMock, seen } });
  return res.data.questions;
}

/** 把一個追問加到白板：放在原便利貼下方，並從原便利貼連線過去（呼叫端用 undoable 包起來） */
export async function addFollowUp(
  parentId: ID,
  s: QuestionSuggestion,
  opts: { by?: 'ai_follow_up' | 'ai_review' | 'ai_auto'; role?: ReviewerId; isMock?: boolean; label?: string } = {},
): Promise<Question> {
  const parent = await db.questions.get(parentId);
  if (!parent) throw new Error('找不到便利貼');
  const all = await db.questions.where('projectId').equals(parent.projectId).toArray();
  const siblings = all.filter((x) => x.origin?.parentId === parentId).length;
  // 放在原便利貼下方偏右（兄弟依序往右排），和其他便利貼重疊就往下移
  const x = parent.x + 40 + siblings * 250;
  let y = parent.y + (parent.h ?? 140) + 90;
  const hit = (yy: number) => all.some((o) => x < o.x + (o.w ?? 230) + 20 && x + 250 > o.x && yy < o.y + (o.h ?? 150) + 20 && yy + 170 > o.y);
  for (let i = 0; i < 40 && hit(y); i++) y += 60;
  const q = await createQuestion(parent.projectId, s.text.trim(), x, y, PURPOSE_NOTE_COLOR[s.purpose]);
  const by = opts.by ?? 'ai_follow_up';
  const isMock = opts.isMock ?? (by === 'ai_review' ? parent.reviews?.isMock : parent.followUps?.isMock) ?? false;
  await updateQuestion(q.id, {
    purposes: [{ purpose: s.purpose, source: 'ai', isMock }],
    explore: 'open',
    origin: { by, why: s.why, isMock, parentId, ...(opts.role ? { role: opts.role } : {}) },
  });
  const label = opts.label ?? (opts.role ? REVIEWER_BY_ID[opts.role].label : '追問');
  await addEdge(parent.projectId, parentId, q.id, label);
  return (await db.questions.get(q.id))!;
}

/** 審查快取的鍵：問題文字、答案、角色都沒變就沿用 */
const reviewKey = (q: Question, roles: ReviewerId[]) => `${q.text}|${q.latestAnswerId ?? '-'}|${[...roles].sort().join(',')}`;

/**
 * 審查小組：選定的角色一起審一張便利貼，只用 1 次 AI。
 * 有答案時連答案一起審；還沒有答案時只審問題本身。同樣的問題、答案與角色再按一次不會再問 AI。
 */
export async function reviewQuestion(provider: AIProvider, questionId: ID, roles: ReviewerId[] = REVIEWER_IDS, force = false): Promise<ReviewItem[]> {
  const q = await db.questions.get(questionId);
  if (!q) throw new Error('找不到便利貼');
  if (!q.text.trim()) throw new Error('便利貼還沒有文字');
  if (!roles.length) throw new Error('請至少選一個審查角色');
  const key = reviewKey(q, roles);
  if (!force && q.reviews?.key === key) return q.reviews.items;
  const answer = q.latestAnswerId ? await db.answers.get(q.latestAnswerId) : undefined;
  const project = await db.projects.get(q.projectId);
  const existing = (await db.questions.where('projectId').equals(q.projectId).toArray()).map((x) => x.text).filter(Boolean);
  const res = await runAI<ReviewOutput>(provider, q.projectId, {
    task: 'review_question',
    input: {
      topic: project?.topic ?? '',
      aim: project?.aim ?? '',
      question: q.text,
      claims: (answer?.claims ?? []).map((c) => ({ text: c.text, kind: c.kind, status: c.status })),
      gaps: answer ? [...answer.gaps, ...answer.limitations].slice(0, 8) : [],
      roles: roles.map((id) => ({ id, label: REVIEWER_BY_ID[id].label, lens: REVIEWER_BY_ID[id].lens })),
      existing,
    },
    validate: (v) => validateReview(v, roles),
  });
  const order = (r: ReviewerId) => REVIEWER_IDS.indexOf(r);
  const items = [...res.data.reviews].sort((a, b) => order(a.role) - order(b.role));
  await updateQuestion(q.id, { reviews: { key, items, isMock: res.isMock, at: Date.now() } });
  return items;
}
