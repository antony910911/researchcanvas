// 結構化輸出驗證：模型回傳格式不合法時拋錯（不靜默修補、不切換服務）
import type { ClaimKind, Purpose } from '../domain/types';
import type { AnswerOutput, ClassifyOutput, ExtractKeywordsOutput } from './types';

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
