// 取得開放取用全文：Europe PMC JATS XML → 依段落切 chunk。
// 原有段落（摘要）不刪除、不改寫：既有答案引用的 chunk 永遠有效；全文段落以新增方式加入。
import { db } from '../db/db';
import { poolPaperIds } from '../db/repo';
import type { Chunk, FullTextStatus, ID, Paper } from '../domain/types';
import { uid } from '../domain/types';
import { fetchEpmcFullText, lookupEpmc } from '../sources/europepmc';
import { epoCreds, EPO_NO_KEY_MSG, fetchEpoClaims } from '../sources/epo';
import { sha256Hex } from '../sources/text';

export interface FullTextReport {
  paperId: ID;
  status: FullTextStatus;
  added: number;
  note: string;
}

async function mark(paper: Paper, patch: Partial<Paper>) {
  await db.papers.update(paper.id, { ...patch, fullTextCheckedAt: Date.now(), updatedAt: Date.now() });
}

export async function fetchFullTextForPaper(paperId: ID): Promise<FullTextReport> {
  const paper = await db.papers.get(paperId);
  if (!paper) throw new Error('找不到文獻');
  const done = (status: FullTextStatus, note: string, added = 0): FullTextReport => ({ paperId, status, added, note });
  if (paper.isMock) return done(paper.fullTextStatus, 'MOCK 文獻不連線');
  if (paper.fullTextStatus === 'full_text') return done('full_text', '已有全文');
  if (paper.patent) return fetchPatentClaims(paper, done);

  let pmcid = paper.externalIds.pmcid;
  if (!pmcid && (paper.externalIds.pmid || paper.externalIds.doi)) {
    const [rec] = await lookupEpmc({ pmid: paper.externalIds.pmid ?? undefined, doi: paper.externalIds.pmid ? undefined : paper.externalIds.doi ?? undefined });
    if (rec?.pmcid) {
      pmcid = rec.pmcid;
      await db.papers.update(paper.id, { externalIds: { ...paper.externalIds, pmcid } });
    }
  }
  if (!pmcid) {
    const note = '沒有 PMCID：Europe PMC 無此文開放全文，可於日後匯入 PDF';
    await mark(paper, { fullTextNote: note });
    return done(paper.fullTextStatus, note);
  }

  const existing = await db.chunks.where('paperId').equals(paper.id).toArray();
  const hasAbstract = existing.some((c) => c.section === 'abstract');
  const outcome = await fetchEpmcFullText(pmcid, !hasAbstract, { timeoutMs: 45000 });
  if (outcome.status === 'not_available') {
    await mark(paper, { fullTextNote: outcome.note });
    return done(paper.fullTextStatus, outcome.note);
  }
  if (outcome.status === 'parse_failed') {
    await mark(paper, { fullTextStatus: 'parse_failed', fullTextNote: outcome.note });
    return done('parse_failed', outcome.note);
  }
  const start = existing.length;
  const chunks: Chunk[] = [];
  for (const c of outcome.chunks) {
    chunks.push({ ...c, id: uid(), paperId: paper.id, ordinal: start + c.ordinal, textHash: await sha256Hex(c.text) });
  }
  const note = `已取得 Europe PMC 開放全文（${chunks.length} 段）`;
  await db.transaction('rw', db.papers, db.chunks, async () => {
    await db.chunks.bulkAdd(chunks);
    await mark(paper, { fullTextStatus: 'full_text', fullTextNote: note });
  });
  return done('full_text', note, chunks.length);
}

/** 專利的「全文」：取請求項（claims），每一項是一段，可以當證據引用 */
async function fetchPatentClaims(paper: Paper, done: (s: FullTextStatus, note: string, added?: number) => FullTextReport): Promise<FullTextReport> {
  const creds = epoCreds();
  if (!creds) return done(paper.fullTextStatus, EPO_NO_KEY_MSG);
  const claims = await fetchEpoClaims(paper.patent!, creds);
  if (!claims?.length) {
    const note = 'EPO 沒有這件專利的請求項全文（通常只有 EP、WO 等少數專利局提供），可以到 Espacenet 看原文';
    await mark(paper, { fullTextNote: note });
    return done(paper.fullTextStatus, note);
  }
  const start = await db.chunks.where('paperId').equals(paper.id).count();
  const chunks: Chunk[] = [];
  for (const [i, text] of claims.entries()) {
    chunks.push({ id: uid(), paperId: paper.id, section: 'claims', ordinal: start + i, text, page: null, xmlParagraphId: `claim-${i + 1}`, textHash: await sha256Hex(text) });
  }
  const note = `已取得 EPO 請求項（${chunks.length} 項）`;
  await db.transaction('rw', db.papers, db.chunks, async () => {
    await db.chunks.bulkAdd(chunks);
    await mark(paper, { fullTextStatus: 'full_text', fullTextNote: note });
  });
  return done('full_text', note, chunks.length);
}

const FULLTEXT_CONCURRENCY = 4;

/** 為文獻池中尚未取得全文的真實文獻取全文（同時 4 篇；背景執行，不必等它完成就能繼續用白板） */
export async function fetchFullTextForPool(
  projectId: ID,
  version: number,
  onProgress?: (done: number, total: number) => void,
  onlyIds?: ID[],
): Promise<FullTextReport[]> {
  const ids = onlyIds ?? (await poolPaperIds(projectId, version));
  const papers = (await db.papers.bulkGet(ids)).filter(
    (p): p is Paper => !!p && !p.isMock && p.fullTextStatus !== 'full_text' && !p.fullTextCheckedAt,
  );
  // 同時處理 4 篇：每篇大多時間在等 Europe PMC 回應；送出間隔仍由 http.ts 依主機限速
  const reports: FullTextReport[] = [];
  let next = 0;
  let done = 0;
  onProgress?.(0, papers.length);
  const worker = async () => {
    while (next < papers.length) {
      const p = papers[next++];
      try {
        reports.push(await fetchFullTextForPaper(p.id));
      } catch (e) {
        reports.push({ paperId: p.id, status: p.fullTextStatus, added: 0, note: (e as Error).message });
      }
      onProgress?.(++done, papers.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(FULLTEXT_CONCURRENCY, papers.length) }, worker));
  onProgress?.(papers.length, papers.length);
  return reports;
}
