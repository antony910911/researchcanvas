// 知識收斂：把選取（或整張白板）的便利貼、答案與證據交給 AI，整理成知識、矛盾、假說與未解問題。
// 流程：產生預覽 → 使用者勾選 → 才寫進白板。只新增卡片與關聯，不修改既有便利貼或答案。
// 每張卡片的來源都經過檢查：便利貼與結論編號必須存在，證據只保留通過證據閘門的。
import type { AIProvider, SynthesizeInput, SynthesizeOutput } from '../ai/types';
import { validateSynthesize } from '../ai/validate';
import { db } from '../db/db';
import { addEdge, createQuestion } from '../db/repo';
import type { Answer, Claim, ID, InsightCard, InsightKind, InsightSource, Question } from '../domain/types';
import { LOCAL_OWNER, uid } from '../domain/types';
import { runAI } from './ai';

/** 一次最多送幾張便利貼、每張最多幾個結論、每個結論附幾句原文 */
export const MAX_NOTES = 80;
const MAX_CLAIMS = 8;
const MAX_QUOTES = 2;
const QUOTE_MAX = 220;

export interface PreviewCard {
  kind: InsightKind;
  title: string;
  body: string;
  sources: InsightSource[];
  evidenceLevel: InsightCard['evidenceLevel'];
  /** 檢查時發現的問題（例如 AI 引用了不存在的結論，已略過） */
  warnings: string[];
}

export interface SynthesisPreview {
  synthesisId: ID;
  projectId: ID;
  provider: string;
  model: string;
  isMock: boolean;
  cards: PreviewCard[];
  /** 問的是同一件事的便利貼 */
  duplicates: { questionIds: ID[]; texts: string[] }[];
  /** 沒有可靠來源而被丟掉的卡片數 */
  dropped: number;
  /** 超過上限沒有送出的便利貼數 */
  skippedNotes: number;
  noteCount: number;
}

interface Ctx {
  notes: { q: Question; answer: Answer | null; claims: Claim[] }[];
}

export async function buildSynthesisInput(projectId: ID, questionIds: ID[]): Promise<{ input: SynthesizeInput; ctx: Ctx; skipped: number }> {
  const project = await db.projects.get(projectId);
  const all = (await db.questions.bulkGet(questionIds)).filter((q): q is Question => !!q && q.projectId === projectId && !!q.text.trim());
  const qs = all.slice(0, MAX_NOTES);
  const answers = new Map(
    (await db.answers.bulkGet(qs.map((q) => q.latestAnswerId).filter((x): x is string => !!x))).filter((a): a is Answer => !!a).map((a) => [a.id, a]),
  );
  const ctx: Ctx = { notes: [] };
  const notes: SynthesizeInput['notes'] = qs.map((q, index) => {
    const answer = (q.latestAnswerId && answers.get(q.latestAnswerId)) || null;
    const claims = (answer?.claims ?? []).slice(0, MAX_CLAIMS);
    ctx.notes.push({ q, answer, claims });
    const ev = new Map((answer?.evidence ?? []).map((e) => [e.id, e]));
    return {
      index,
      question: q.text.trim(),
      userNotes: q.userNotes.trim().slice(0, 400),
      claims: claims.map((c, i) => ({
        index: i,
        text: c.text,
        status: c.status,
        relation: c.relation,
        support: c.support?.verdict ?? null,
        quotes: c.evidenceIds
          .map((id) => ev.get(id))
          .filter((e) => !!e && e.verification === 'verified_quote')
          .slice(0, MAX_QUOTES)
          .map((e) => (e!.quote.length > QUOTE_MAX ? e!.quote.slice(0, QUOTE_MAX) + '…' : e!.quote)),
      })),
      gaps: (answer?.gaps ?? []).slice(0, 3),
    };
  });
  return { input: { topic: project?.topic ?? '', notes }, ctx, skipped: all.length - qs.length };
}

/** 檢查 AI 給的來源：編號要存在；知識卡與矛盾卡一定要有結論，矛盾卡至少兩個 */
export function gateSynthesis(out: SynthesizeOutput, ctx: Ctx): { cards: PreviewCard[]; dropped: number; duplicates: SynthesisPreview['duplicates'] } {
  const cards: PreviewCard[] = [];
  let dropped = 0;
  for (const c of out.cards) {
    const warnings: string[] = [];
    const byNote = new Map<number, Set<number>>();
    for (const s of c.sources) {
      const n = ctx.notes[s.note];
      if (!n) {
        warnings.push(`AI 引用了不存在的便利貼 ${s.note}，已略過`);
        continue;
      }
      const set = byNote.get(s.note) ?? new Set<number>();
      for (const ci of s.claims) {
        if (n.claims[ci]) set.add(ci);
        else warnings.push(`AI 引用了「${n.q.text.slice(0, 12)}…」不存在的結論 ${ci}，已略過`);
      }
      byNote.set(s.note, set);
    }
    const sources: InsightSource[] = [];
    const usedClaims: Claim[] = [];
    for (const [ni, set] of byNote) {
      const n = ctx.notes[ni];
      const claims = [...set].map((i) => n.claims[i]);
      usedClaims.push(...claims);
      const verified = new Set((n.answer?.evidence ?? []).filter((e) => e.verification === 'verified_quote').map((e) => e.id));
      sources.push({
        questionId: n.q.id,
        answerId: n.answer?.id ?? null,
        claimIds: claims.map((x) => x.id),
        evidenceIds: [...new Set(claims.flatMap((x) => x.evidenceIds).filter((id) => verified.has(id)))],
      });
    }
    const needsClaims = c.kind === 'knowledge' || c.kind === 'conflict';
    if (!sources.length || (needsClaims && usedClaims.length < (c.kind === 'conflict' ? 2 : 1))) {
      dropped++;
      continue;
    }
    const solid = usedClaims.every((x) => x.status === 'ok' && (!x.support || x.support.verdict === 'supports'));
    cards.push({ kind: c.kind, title: c.title, body: c.body, sources, evidenceLevel: needsClaims ? (solid ? 'ok' : 'partial') : 'none', warnings });
  }
  const duplicates = out.duplicates
    .map((g) => [...new Set(g)].map((i) => ctx.notes[i]).filter((n) => !!n))
    .filter((g) => g.length >= 2)
    .map((g) => ({ questionIds: g.map((n) => n.q.id), texts: g.map((n) => n.q.text) }));
  return { cards, dropped, duplicates };
}

export async function runSynthesis(provider: AIProvider, projectId: ID, questionIds: ID[]): Promise<SynthesisPreview> {
  const { input, ctx, skipped } = await buildSynthesisInput(projectId, questionIds);
  if (input.notes.length < 2) throw new Error('至少要有兩張寫了問題的便利貼才能收斂');
  const res = await runAI<SynthesizeOutput>(provider, projectId, { task: 'synthesize', input, validate: validateSynthesize });
  const g = gateSynthesis(res.data, ctx);
  return {
    synthesisId: uid(),
    projectId,
    provider: res.provider,
    model: res.model,
    isMock: res.isMock,
    cards: g.cards,
    duplicates: g.duplicates,
    dropped: g.dropped,
    skippedNotes: skipped,
    noteCount: input.notes.length,
  };
}

export const CARD_W = 260;
const GAP_X = 40;
const GAP_Y = 300;
const KIND_ORDER: InsightKind[] = ['knowledge', 'conflict', 'hypothesis', 'gap'];

/**
 * 把勾選的卡片放上白板：放在來源便利貼的右邊，依種類排成欄；每張卡片連到它的來源便利貼。
 * gapsAsQuestions：未解問題改放成問題便利貼（可以接著找答案）。
 */
export async function placeInsights(preview: SynthesisPreview, chosen: number[], opts: { gapsAsQuestions: boolean }): Promise<{ cards: number; questions: number }> {
  const picked = chosen.map((i) => preview.cards[i]).filter(Boolean);
  const srcIds = [...new Set(picked.flatMap((c) => c.sources.map((s) => s.questionId)))];
  const srcs = (await db.questions.bulkGet(srcIds)).filter((q): q is Question => !!q);
  const right = srcs.length ? Math.max(...srcs.map((q) => q.x + (q.w ?? 240))) + 160 : 0;
  const top = srcs.length ? Math.min(...srcs.map((q) => q.y)) : 0;
  const now = Date.now();
  let cards = 0;
  let questions = 0;
  const cols = KIND_ORDER.map((k) => picked.filter((c) => c.kind === k));
  let col = 0;
  for (const list of cols) {
    if (!list.length) continue;
    for (const [row, c] of list.entries()) {
      const x = right + col * (CARD_W + GAP_X);
      const y = top + row * GAP_Y;
      let targetId: ID;
      if (c.kind === 'gap' && opts.gapsAsQuestions) {
        const q = await createQuestion(preview.projectId, c.title, x, y);
        await db.questions.update(q.id, {
          userNotes: c.body,
          origin: { by: 'ai_synthesis', why: c.body, isMock: preview.isMock },
        });
        targetId = q.id;
        questions++;
      } else {
        const card: InsightCard = {
          id: uid(),
          ownerId: LOCAL_OWNER,
          createdAt: now,
          updatedAt: now,
          projectId: preview.projectId,
          kind: c.kind,
          title: c.title,
          body: c.body,
          sources: c.sources,
          evidenceLevel: c.evidenceLevel,
          x,
          y,
          synthesisId: preview.synthesisId,
          provider: preview.provider,
          model: preview.model,
          isMock: preview.isMock,
        };
        await db.cards.add(card);
        targetId = card.id;
        cards++;
      }
      for (const s of c.sources) await addEdge(preview.projectId, s.questionId, targetId);
    }
    col++;
  }
  return { cards, questions };
}

export async function updateCard(id: ID, patch: Partial<InsightCard>) {
  await db.cards.update(id, { ...patch, updatedAt: Date.now() });
}

export async function deleteCard(id: ID) {
  await db.transaction('rw', db.cards, db.edges, async () => {
    await db.edges.filter((e) => e.source === id || e.target === id).delete();
    await db.cards.delete(id);
  });
}
