// 結構化輸出驗證：模型回傳格式不合法時拋錯（不靜默修補、不切換服務）
import type { ClaimKind, Purpose } from '../domain/types';
import { REVIEWER_IDS, type ReviewerId } from '../domain/reviewers';
import type { AnswerOutput, ClassifyOutput, ExtractKeywordsOutput, FollowUpOutput, JudgeOutput, ProposeOutput, ReviewItem, ReviewOutput, JudgeClaimsOutput, SupportVerdict, SynthesizeOutput } from './types';

class SchemaError extends Error {
  constructor(msg: string) {
    super('AI 輸出格式不合法：' + msg);
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const strArr = (v: unknown, f: string): string[] => {
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw new SchemaError(`${f} 必須是字串陣列`);
  return v;
};
const str = (v: unknown, f: string): string => {
  if (typeof v !== 'string') throw new SchemaError(`${f} 必須是字串`);
  return v;
};
const nullable = <T>(v: unknown, check: (x: unknown) => x is T, f: string): T | null => {
  if (v === null || v === undefined) return null;
  if (!check(v)) throw new SchemaError(`${f} 型別錯誤`);
  return v;
};
const isStr = (x: unknown): x is string => typeof x === 'string';

/** 數值表裡的文字欄位：模型有時給數字、陣列或物件，轉成文字；空的視為 null（數值表只是輔助，不因格式小錯丟掉整個答案） */
const looseText = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v.trim() || null;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map(looseText).filter(Boolean).join('；') || null;
  if (typeof v === 'object') return Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}: ${looseText(x) ?? ''}`).join('；') || null;
  return null;
};
/** 數值：接受 "0.4"、"1,200" 這類字串；看不懂就是 null */
const looseNum = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const n = Number(v.replace(/,/g, '').trim());
    return v.trim() && Number.isFinite(n) ? n : null;
  }
  return null;
};
const looseStrArr = (v: unknown): string[] => (Array.isArray(v) ? v.map(looseText).filter((x): x is string => !!x) : typeof v === 'string' && v.trim() ? [v.trim()] : []);

const PURPOSES: Purpose[] = ['map', 'method', 'number', 'gap'];
const KINDS: ClaimKind[] = ['fact', 'author_interpretation', 'ai_inference'];

export function validateKeywords(v: unknown): ExtractKeywordsOutput {
  if (!isObj(v)) throw new SchemaError('必須是物件');
  return {
    concepts: strArr(v.concepts, 'concepts'),
    synonyms: strArr(v.synonyms, 'synonyms'),
    mesh: strArr(v.mesh, 'mesh'),
    booleanQuery: str(v.booleanQuery, 'booleanQuery'),
  };
}

export function validateClassify(v: unknown): ClassifyOutput {
  if (!isObj(v)) throw new SchemaError('必須是物件');
  const purposes = strArr(v.purposes, 'purposes');
  for (const p of purposes) if (!PURPOSES.includes(p as Purpose)) throw new SchemaError(`未知目的 ${p}`);
  return { purposes: purposes as Purpose[], rationale: str(v.rationale, 'rationale') };
}

export function validateAnswer(v: unknown): AnswerOutput {
  if (!isObj(v)) throw new SchemaError('必須是物件');
  if (!Array.isArray(v.evidence)) throw new SchemaError('evidence 必須是陣列');
  const evidence = v.evidence.map((e, i) => {
    if (!isObj(e)) throw new SchemaError(`evidence[${i}]`);
    return { chunkId: str(e.chunkId, `evidence[${i}].chunkId`), quote: str(e.quote, `evidence[${i}].quote`) };
  });
  if (!Array.isArray(v.claims)) throw new SchemaError('claims 必須是陣列');
  const claims = v.claims.map((c, i) => {
    if (!isObj(c)) throw new SchemaError(`claims[${i}]`);
    const kind = str(c.kind, `claims[${i}].kind`) as ClaimKind;
    if (!KINDS.includes(kind)) throw new SchemaError(`claims[${i}].kind 未知`);
    const relation = str(c.relation, `claims[${i}].relation`);
    if (!['supports', 'refutes', 'context'].includes(relation)) throw new SchemaError(`claims[${i}].relation 未知`);
    const refs = (Array.isArray(c.evidenceRefs) ? c.evidenceRefs : c.evidenceRefs === undefined || c.evidenceRefs === null ? [] : [c.evidenceRefs]).map(looseNum);
    if (!refs.every((n) => n !== null && Number.isInteger(n))) throw new SchemaError(`claims[${i}].evidenceRefs`);
    return {
      text: str(c.text, `claims[${i}].text`),
      kind,
      relation: relation as AnswerOutput['claims'][number]['relation'],
      evidenceRefs: refs as number[],
    };
  });
  const measurements = (Array.isArray(v.measurements) ? v.measurements : []).filter(isObj).map((m) => {
    const ref = looseNum(m.evidenceRef);
    return {
      value: looseNum(m.value),
      unit: looseText(m.unit),
      baseline: looseText(m.baseline),
      conditions: looseText(m.conditions),
      evidenceRef: ref !== null && Number.isInteger(ref) ? ref : null,
    };
  });
  return {
    claims,
    evidence,
    measurements,
    limitations: looseStrArr(v.limitations),
    gaps: looseStrArr(v.gaps),
  };
}

const INSIGHT_KINDS = ['knowledge', 'conflict', 'hypothesis', 'gap'] as const;
const toInt = (x: unknown) => (typeof x === 'number' ? x : typeof x === 'string' && x.trim() !== '' ? Number(x) : NaN);

/** 知識收斂的輸出：寬鬆處理，格式不對的卡片略過（不讓整批失敗） */
export function validateSynthesize(v: unknown): SynthesizeOutput {
  if (!isObj(v)) throw new SchemaError('必須是物件');
  if (!Array.isArray(v.cards)) throw new SchemaError('cards 必須是陣列');
  const cards: SynthesizeOutput['cards'] = [];
  for (const c of v.cards) {
    if (!isObj(c)) continue;
    const kind = String(c.kind ?? '').toLowerCase();
    const title = typeof c.title === 'string' ? c.title.trim() : '';
    if (!(INSIGHT_KINDS as readonly string[]).includes(kind) || !title) continue;
    const sources: SynthesizeOutput['cards'][number]['sources'] = [];
    for (const s of Array.isArray(c.sources) ? c.sources : []) {
      if (!isObj(s)) continue;
      const note = toInt(s.note);
      if (!Number.isInteger(note)) continue;
      const claims = (Array.isArray(s.claims) ? s.claims : []).map(toInt).filter((n) => Number.isInteger(n));
      sources.push({ note, claims });
    }
    cards.push({ kind: kind as SynthesizeOutput['cards'][number]['kind'], title, body: typeof c.body === 'string' ? c.body.trim() : '', sources });
  }
  const duplicates = (Array.isArray(v.duplicates) ? v.duplicates : [])
    .filter(Array.isArray)
    .map((g: unknown[]) => g.map(toInt).filter((n) => Number.isInteger(n)))
    .filter((g: number[]) => g.length >= 2);
  return { cards, duplicates };
}

export function validateJudgeClaims(v: unknown): JudgeClaimsOutput {
  if (!isObj(v)) throw new SchemaError('必須是物件');
  const list = Array.isArray(v.judgements) ? v.judgements : Array.isArray(v) ? v : null;
  if (!list) throw new SchemaError('judgements 必須是陣列');
  const out: JudgeClaimsOutput['judgements'] = [];
  for (const j of list) {
    if (!isObj(j)) continue;
    const index = typeof j.index === 'number' ? j.index : Number(j.index);
    const verdict = String(j.verdict ?? '').toLowerCase();
    if (!Number.isInteger(index) || !['supports', 'partial', 'contradicts', 'unrelated'].includes(verdict)) continue;
    out.push({ index, verdict: verdict as SupportVerdict, rationale: typeof j.rationale === 'string' ? j.rationale.trim() : '' });
  }
  return { judgements: out };
}

export function validateJudge(v: unknown): JudgeOutput {
  if (!isObj(v)) throw new SchemaError('必須是物件');
  const verdict = str(v.verdict, 'verdict');
  if (!['supports', 'partial', 'contradicts', 'unrelated'].includes(verdict)) throw new SchemaError('verdict 未知');
  return {
    verdict: verdict as JudgeOutput['verdict'],
    chunkId: nullable(v.chunkId, isStr, 'chunkId'),
    quote: nullable(v.quote, isStr, 'quote'),
    rationale: str(v.rationale, 'rationale'),
  };
}

/** 從模型回傳文字取出 JSON（容許 ```json 區塊） */
export function parseModelJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    return JSON.parse(t);
  } catch {
    const m = t.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        return JSON.parse(m[0]);
      } catch {
        /* fallthrough */
      }
    }
    throw new SchemaError('模型沒有回傳合法的 JSON');
  }
}

function suggestions(v: unknown, max: number) {
  if (!isObj(v) || !Array.isArray(v.questions)) throw new SchemaError('questions 必須是陣列');
  const seen = new Set<string>();
  const out = v.questions.map((q, i) => {
    if (!isObj(q)) throw new SchemaError(`questions[${i}]`);
    const purpose = str(q.purpose, `questions[${i}].purpose`) as Purpose;
    if (!PURPOSES.includes(purpose)) throw new SchemaError(`questions[${i}].purpose 未知`);
    return { text: str(q.text, `questions[${i}].text`).trim(), purpose, why: typeof q.why === 'string' ? q.why.trim() : '' };
  }).filter((q) => q.text && !seen.has(q.text) && seen.add(q.text));
  if (!out.length) throw new SchemaError('沒有任何問題');
  return out.slice(0, max);
}

export function validatePropose(v: unknown): ProposeOutput {
  return { questions: suggestions(v, 20) };
}

export function validateFollowUp(v: unknown): FollowUpOutput {
  return { questions: suggestions(v, 3) };
}

/** 審查：只收認得的角色；每個角色最多 3 點意見、1 個建議問題；同一角色重複出現只留第一個 */
export function validateReview(v: unknown, allowed: readonly string[] = REVIEWER_IDS): ReviewOutput {
  if (!isObj(v) || !Array.isArray(v.reviews)) throw new SchemaError('reviews 必須是陣列');
  const seen = new Set<string>();
  const out: ReviewItem[] = [];
  for (const [i, r] of v.reviews.entries()) {
    if (!isObj(r)) throw new SchemaError(`reviews[${i}]`);
    const role = str(r.role, `reviews[${i}].role`) as ReviewerId;
    if (!REVIEWER_IDS.includes(role) || !allowed.includes(role) || seen.has(role)) continue;
    seen.add(role);
    const comments = (Array.isArray(r.comments) ? r.comments : []).filter((c): c is string => typeof c === 'string').map((c) => c.trim()).filter(Boolean).slice(0, 3);
    let question: ReviewItem['question'] = null;
    if (isObj(r.question) && typeof r.question.text === 'string' && r.question.text.trim()) {
      try {
        question = suggestions({ questions: [r.question] }, 1)[0];
      } catch {
        question = null;
      }
    }
    if (comments.length || question) out.push({ role, comments, question });
  }
  if (!out.length) throw new SchemaError('沒有任何審查意見');
  return { reviews: out };
}
