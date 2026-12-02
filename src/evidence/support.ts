// 主張支持度判斷（L3）：引文存在（證據閘門）之後，再請 AI 判斷「引用的原文是否真的支持這個結論」。
// 一個答案只多呼叫一次：所有結論放在同一次判斷，每個結論只看它自己引用的段落。
// 判斷結果只會讓結論變得更保守（通過 → 待查核），不會把證據不足的結論升級。
import type { AIProvider, JudgeClaimsOutput } from '../ai/types';
import { validateJudgeClaims } from '../ai/validate';
import type { Chunk, Claim, Evidence, ID } from '../domain/types';
import { runAI } from '../services/ai';

/** 每個結論最多附幾段原文、每段最多幾個字 */
const PASSAGES_PER_CLAIM = 3;
const PASSAGE_MAX = 1500;

export interface SupportResult {
  claims: Claim[];
  supportCheck: { provider: string; model: string } | { error: string } | null;
}

export async function checkClaimSupport(provider: AIProvider, projectId: ID, claims: Claim[], evidence: Evidence[], chunks: Map<string, Chunk>): Promise<SupportResult> {
  const evById = new Map(evidence.map((e) => [e.id, e]));
  const items = claims
    .map((c, index) => {
      const seen = new Set<string>();
      const passages = c.evidenceIds
        .map((id) => evById.get(id))
        .filter((e): e is Evidence => !!e && e.verification === 'verified_quote')
        .map((e) => chunks.get(e.chunkId))
        .filter((ch): ch is Chunk => !!ch && !seen.has(ch.id) && !!seen.add(ch.id))
        .slice(0, PASSAGES_PER_CLAIM)
        .map((ch) => ({ chunkId: ch.id, section: ch.section, text: ch.text.slice(0, PASSAGE_MAX) }));
      return { index, text: c.text, passages };
    })
    .filter((x) => x.passages.length > 0);
  if (!items.length) return { claims, supportCheck: null };

  let res: { data: JudgeClaimsOutput; provider: string; model: string };
  try {
    res = await runAI<JudgeClaimsOutput>(provider, projectId, { task: 'judge_claims', input: { claims: items }, validate: validateJudgeClaims });
  } catch (e) {
    return { claims, supportCheck: { error: `支持度判斷失敗：${(e as Error).message}` } };
  }
  const byIndex = new Map(res.data.judgements.map((j) => [j.index, j]));
  const asked = new Set(items.map((i) => i.index));
  const out = claims.map((c, i) => {
    const j = asked.has(i) ? byIndex.get(i) : undefined;
    if (!j) return c;
    const status: Claim['status'] = j.verdict !== 'supports' && c.status === 'ok' ? 'needs_check' : c.status;
    return { ...c, status, support: { verdict: j.verdict, rationale: j.rationale } };
  });
  return { claims: out, supportCheck: { provider: res.provider, model: res.model } };
}
