import { epoSource } from './epo';
import { europePmcSource } from './europepmc';
import { mockSource } from './mockSource';
import { openAlexSource } from './openalex';
import { pubmedSource } from './pubmed';
import type { LiteratureSource, SearchQuery, SourceResult } from './types';

import { normTitle } from './normTitle';

/** 一筆紀錄的所有可比對鍵：PMID、DOI、正規化標題 */
const keys = (r: SourceResult) => {
  const { pmid, doi } = r.paper.externalIds;
  return [pmid && `pmid:${pmid}`, doi && `doi:${doi.toLowerCase()}`, `t:${normTitle(r.paper.title)}`].filter(Boolean) as string[];
};

/** 同一篇在多個來源時保留哪一筆：Europe PMC（有 PMCID 可取全文）> PubMed > OpenAlex */
const RANK: Record<string, number> = { europepmc: 3, pubmed: 2, openalex: 1 };

/**
 * 合併多個來源並去重（PMID、DOI 或標題任一相同即視為同一篇）。
 * 依各來源的相關性名次交錯排列（每個來源的第 1 名、第 2 名…），重複時保留排序較優先的來源，並補齊缺少的識別碼與摘要。
 */
export function mergeResults(...lists: SourceResult[][]): SourceResult[] {
  const out: SourceResult[] = [];
  const index = new Map<string, number>();
  const interleaved: SourceResult[] = [];
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest; i++) for (const l of [...lists].reverse()) if (l[i]) interleaved.push(l[i]);
  for (const r of interleaved) {
    const ks = keys(r);
    const hit = ks.map((k) => index.get(k)).find((x) => x !== undefined);
    if (hit === undefined) {
      out.push({ ...r, score: 1000 - out.length });
      ks.forEach((k) => index.set(k, out.length - 1));
      continue;
    }
    const prev = out[hit];
    const keep = (RANK[prev.paper.source] ?? 0) >= (RANK[r.paper.source] ?? 0) ? prev : { ...r, paper: { ...r.paper }, score: prev.score };
    const other = keep === prev ? r : prev;
    keep.paper.externalIds = {
      pmid: keep.paper.externalIds.pmid ?? other.paper.externalIds.pmid,
      pmcid: keep.paper.externalIds.pmcid ?? other.paper.externalIds.pmcid,
      doi: keep.paper.externalIds.doi ?? other.paper.externalIds.doi,
    };
    if (!keep.chunks.length && other.chunks.length) {
      keep.chunks = other.chunks;
      keep.paper.abstract = other.paper.abstract;
      keep.paper.fullTextStatus = other.paper.fullTextStatus;
    }
    out[hit] = keep;
    keys(keep).forEach((k) => index.set(k, hit));
  }
  return out;
}

/** PubMed、OpenAlex 回來之後，最多再等 Europe PMC 多久（篇數多時 Europe PMC 很慢，給多一點時間） */
export const epmcGraceMs = (limit: number) => Math.min(6000 + Math.min(limit, EPMC_MAX) * 120, 18000);
const EPMC_MAX = 100;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 最近一次合併搜尋的說明（例如某個來源太慢被略過） */
export let lastSearchNote: string | null = null;

const NAMES: Record<string, string> = { pubmed: 'PubMed', europepmc: 'Europe PMC', openalex: 'OpenAlex' };

export const combinedSource: LiteratureSource = {
  // id 沿用舊名，舊的檢索紀錄才對得上
  id: 'pubmed+europepmc',
  label: 'PubMed + Europe PMC + OpenAlex（合併去重）',
  isMock: false,
  available: true,
  async search(q: SearchQuery) {
    lastSearchNote = null;
    const limit = q.limit ?? 25;
    type R = { ok: true; v: SourceResult[] } | { ok: false; e: unknown };
    const settle = (p: Promise<SourceResult[]>): Promise<R> => p.then((v) => ({ ok: true as const, v }), (e) => ({ ok: false as const, e }));
    // 三個資料庫同時查；合併去重後再取前 limit 篇，所以選幾篇就最多幾篇
    // Europe PMC 篇數多時常常逾時，最多只向它要 100 篇；大量的部分由 PubMed 與 OpenAlex 補足
    const epP = settle(europePmcSource.search({ ...q, limit: Math.min(limit, EPMC_MAX) }));
    const [pm, oa] = await Promise.all([settle(pubmedSource.search(q)), settle(openAlexSource.search(q))]);
    // Europe PMC 常常很慢（數十秒），PubMed、OpenAlex 回來後最多再等它一下，等不到就先不用
    const grace = epmcGraceMs(limit);
    const anyOk = pm.ok || oa.ok;
    const ep: R | null = anyOk ? await Promise.race([epP, sleep(grace).then(() => null)]) : await epP;
    const missing: string[] = [];
    if (!pm.ok) missing.push('PubMed 這次沒有回應');
    if (!oa.ok) missing.push(/額度/.test(String((oa.e as Error)?.message)) ? (oa.e as Error).message : 'OpenAlex 這次沒有回應');
    if (!ep) missing.push(`Europe PMC 超過 ${Math.round(grace / 1000)} 秒沒回應，先略過`);
    else if (!ep.ok) missing.push('Europe PMC 這次沒有回應');
    if (!pm.ok && !oa.ok && (!ep || !ep.ok)) throw pm.e;
    if (missing.length) lastSearchNote = missing.join('；');
    const lists = [pm.ok ? pm.v : [], ep?.ok ? ep.v : [], oa.ok ? oa.v : []];
    return mergeResults(...lists).slice(0, limit);
  },
};

export const SOURCES: LiteratureSource[] = [combinedSource, openAlexSource, pubmedSource, europePmcSource, epoSource, mockSource];
export { epoSource, europePmcSource, mockSource, openAlexSource, pubmedSource, NAMES as SOURCE_NAMES };
