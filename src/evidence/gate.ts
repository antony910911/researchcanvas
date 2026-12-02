// 證據安全閘門（規格書第 3 頁，不可省略）
// 1. 每個引用的 chunk 必須屬於「當前文獻池版本」
// 2. 引文經正規化後必須逐字存在於該 chunk 原文
// 3. 文獻後設資料（paperId、section、PMID、DOI）一律由資料庫取得，不採用模型輸出
// 4. 失敗的證據標 failed；依賴它的結論標「待查核」或「證據不足」
// 注意：字串比對只證明引文存在，不證明它支持結論 → 結論仍需人工審核。
import type { Claim, Chunk, Evidence, Measurement, Paper } from '../domain/types';
import { uid } from '../domain/types';
import type { AnswerOutput } from '../ai/types';
import { locateQuote } from './normalize';

export interface GateContext {
  /** 當前池版本內的所有段落 */
  poolChunks: Map<string, Chunk>;
  papers: Map<string, Paper>;
}

export interface GateResult {
  claims: Claim[];
  evidence: Evidence[];
  measurements: Measurement[];
}

export function applyEvidenceGate(out: AnswerOutput, ctx: GateContext): GateResult {
  const evidence: Evidence[] = out.evidence.map((e) => {
    const id = uid();
    const chunk = ctx.poolChunks.get(e.chunkId);
    if (!chunk) {
      return {
        id, paperId: '', chunkId: e.chunkId, quote: e.quote, section: 'other', page: null, pmid: null, doi: null,
        textScope: 'abstract', verification: 'failed', verificationNote: '引用的段落不屬於目前文獻池版本',
      };
    }
    const paper = ctx.papers.get(chunk.paperId);
    const base = {
      id,
      paperId: chunk.paperId,
      chunkId: chunk.id,
      quote: e.quote,
      section: chunk.section,
      page: chunk.page,
      pmid: paper?.externalIds.pmid ?? null,
      doi: paper?.externalIds.doi ?? null,
      textScope: paper?.fullTextStatus === 'full_text' ? ('full_text' as const) : ('abstract' as const),
    };
    if (!paper) return { ...base, verification: 'failed', verificationNote: '找不到文獻紀錄' };
    const loc = locateQuote(chunk.text, e.quote);
    if (!loc) return { ...base, verification: 'failed', verificationNote: '原文中找不到此引文（可能被改寫或虛構）' };
    return { ...base, verification: 'verified_quote', quoteStart: loc.start, quoteEnd: loc.end };
  });

  const claims: Claim[] = out.claims.map((c) => {
    const refs = c.evidenceRefs.filter((i) => i >= 0 && i < evidence.length);
    const ev = refs.map((i) => evidence[i]);
    const verified = ev.filter((e) => e.verification === 'verified_quote');
    let status: Claim['status'];
    if (verified.length === 0) status = 'insufficient_evidence';
    else if (verified.length < ev.length || refs.length < c.evidenceRefs.length) status = 'needs_check';
    else status = 'ok';
    return {
      id: uid(),
      text: c.text,
      // 沒有任何已驗證證據的「事實」或「作者解釋」，降級為 AI 推論
      kind: verified.length === 0 ? 'ai_inference' : c.kind,
      relation: c.relation,
      evidenceIds: ev.map((e) => e.id),
      status,
    };
  });

  const measurements: Measurement[] = out.measurements.map((m) => {
    const e = m.evidenceRef !== null ? evidence[m.evidenceRef] : undefined;
    const ok = e && e.verification === 'verified_quote';
    return {
      id: uid(),
      value: m.value,
      unit: m.unit,
      baseline: m.baseline,
      conditions: m.conditions,
      // 沒有已驗證證據的數字不保留出處連結
      evidenceId: ok ? e.id : null,
    };
  });

  return { claims, evidence, measurements };
}
