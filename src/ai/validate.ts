// 結構化輸出驗證：模型回傳格式不合法時拋錯（不靜默修補、不切換服務）
import type { ClaimKind, Purpose } from '../domain/types';
import { REVIEWER_IDS, type ReviewerId } from '../domain/reviewers';
import type { AnswerOutput, ClassifyOutput, ExtractKeywordsOutput, FollowUpOutput, JudgeOutput, ProposeOutput, ReviewItem, ReviewOutput } from './types';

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
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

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
    if (!Array.isArray(c.evidenceRefs) || !c.evidenceRefs.every((n) => Number.isInteger(n)))
      throw new SchemaError(`claims[${i}].evidenceRefs`);
    return {
      text: str(c.text, `claims[${i}].text`),
      kind,
      relation: relation as AnswerOutput['claims'][number]['relation'],
      evidenceRefs: c.evidenceRefs as number[],
    };
  });
  if (!Array.isArray(v.measurements)) throw new SchemaError('measurements 必須是陣列');
  const measurements = v.measurements.map((m, i) => {
    if (!isObj(m)) throw new SchemaError(`measurements[${i}]`);
    return {
      value: nullable(m.value, isNum, `measurements[${i}].value`),
      unit: nullable(m.unit, isStr, 'unit'),
      baseline: nullable(m.baseline, isStr, 'baseline'),
      conditions: nullable(m.conditions, isStr, 'conditions'),
      evidenceRef: nullable(m.evidenceRef, isNum, 'evidenceRef'),
    };
  });
  return {
    claims,
    evidence,
    measurements,
    limitations: strArr(v.limitations, 'limitations'),
    gaps: strArr(v.gaps, 'gaps'),
  };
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
