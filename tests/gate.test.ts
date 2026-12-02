import { describe, expect, it } from 'vitest';
import type { Chunk, Paper } from '../src/domain/types';
import { applyEvidenceGate } from '../src/evidence/gate';
import { locateQuote } from '../src/evidence/normalize';

const chunk: Chunk = {
  id: 'c1', paperId: 'p1', section: 'results', ordinal: 0, page: 3, xmlParagraphId: null, textHash: '',
  text: 'On the test set the soft sensor reached a root mean square error of 310 mg/L for total VFA.',
};
const paper = {
  id: 'p1', externalIds: { pmid: 'MOCK-1', pmcid: null, doi: null }, fullTextStatus: 'full_text',
} as unknown as Paper;
const ctx = { poolChunks: new Map([[chunk.id, chunk]]), papers: new Map([[paper.id, paper]]) };

describe('locateQuote', () => {
  it('忽略大小寫、空白與全形差異，並回傳原文位置', () => {
    const loc = locateQuote(chunk.text, '  ROOT mean   square error of ３１０ mg/L ');
    expect(loc).not.toBeNull();
    expect(chunk.text.slice(loc!.start, loc!.end)).toBe('root mean square error of 310 mg/L');
  });
  it('找不到被改寫的數字', () => {
    expect(locateQuote(chunk.text, 'root mean square error of 210 mg/L')).toBeNull();
  });
  it('過短引文不算證據', () => {
    expect(locateQuote(chunk.text, 'VFA')).toBeNull();
  });
});

describe('applyEvidenceGate', () => {
  it('通過比對的引用：後設資料取自資料庫', () => {
    const r = applyEvidenceGate(
      {
        evidence: [{ chunkId: 'c1', quote: 'root mean square error of 310 mg/L' }],
        claims: [{ text: 'x', kind: 'fact', relation: 'supports', evidenceRefs: [0] }],
        measurements: [{ value: 310, unit: 'mg/L', baseline: null, conditions: null, evidenceRef: 0 }],
        limitations: [], gaps: [],
      },
      ctx,
    );
    expect(r.evidence[0].verification).toBe('verified_quote');
    expect(r.evidence[0].pmid).toBe('MOCK-1');
    expect(r.evidence[0].page).toBe(3);
    expect(r.claims[0].status).toBe('ok');
    expect(r.claims[0].kind).toBe('fact');
    expect(r.measurements[0].evidenceId).toBe(r.evidence[0].id);
  });

  it('虛構引文 → 證據失敗、結論證據不足並降級為 AI 推論、數字不掛出處', () => {
    const r = applyEvidenceGate(
      {
        evidence: [{ chunkId: 'c1', quote: 'the error was reduced by 90 percent' }],
        claims: [{ text: 'x', kind: 'fact', relation: 'supports', evidenceRefs: [0] }],
        measurements: [{ value: 90, unit: '%', baseline: null, conditions: null, evidenceRef: 0 }],
        limitations: [], gaps: [],
      },
      ctx,
    );
    expect(r.evidence[0].verification).toBe('failed');
    expect(r.claims[0].status).toBe('insufficient_evidence');
    expect(r.claims[0].kind).toBe('ai_inference');
    expect(r.measurements[0].evidenceId).toBeNull();
  });

  it('池外段落 → 失敗', () => {
    const r = applyEvidenceGate(
      {
        evidence: [{ chunkId: 'not-in-pool', quote: 'root mean square error of 310 mg/L' }],
        claims: [{ text: 'x', kind: 'fact', relation: 'supports', evidenceRefs: [0, 5] }],
        measurements: [], limitations: [], gaps: [],
      },
      ctx,
    );
    expect(r.evidence[0].verification).toBe('failed');
    expect(r.evidence[0].verificationNote).toMatch(/文獻池/);
    expect(r.claims[0].status).toBe('insufficient_evidence');
  });

  it('部分證據失敗 → 待查核', () => {
    const r = applyEvidenceGate(
      {
        evidence: [
          { chunkId: 'c1', quote: 'root mean square error of 310 mg/L' },
          { chunkId: 'c1', quote: 'made up sentence that is not there' },
        ],
        claims: [{ text: 'x', kind: 'author_interpretation', relation: 'supports', evidenceRefs: [0, 1] }],
        measurements: [], limitations: [], gaps: [],
      },
      ctx,
    );
    expect(r.claims[0].status).toBe('needs_check');
    expect(r.claims[0].kind).toBe('author_interpretation');
  });
});
