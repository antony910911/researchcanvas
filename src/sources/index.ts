import { europePmcSource } from './europepmc';
import { mockSource } from './mockSource';
import { pubmedSource } from './pubmed';
import type { LiteratureSource, SearchQuery, SourceResult } from './types';

import { normTitle } from './normTitle';

/** 一筆紀錄的所有可比對鍵：PMID、DOI、正規化標題 */
const keys = (r: SourceResult) => {
  const { pmid, doi } = r.paper.externalIds;
  return [pmid && `pmid:${pmid}`, doi && `doi:${doi.toLowerCase()}`, `t:${normTitle(r.paper.title)}`].filter(Boolean) as string[];
};

/** 合併兩個來源並去重（PMID、DOI 或標題任一相同即視為同一篇）；重複時保留 Europe PMC 紀錄（有 PMCID 可取全文），並補齊缺少的識別碼 */
export function mergeResults(a: SourceResult[], b: SourceResult[]): SourceResult[] {
  const out: SourceResult[] = [];
  const index = new Map<string, number>();
  const interleaved: SourceResult[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (b[i]) interleaved.push(b[i]);
    if (a[i]) interleaved.push(a[i]);
  }
  for (const r of interleaved) {
    const ks = keys(r);
    const hit = ks.map((k) => index.get(k)).find((x) => x !== undefined);
    if (hit === undefined) {
      out.push({ ...r, score: 1000 - out.length });
      ks.forEach((k) => index.set(k, out.length - 1));
      continue;
    }
    const prev = out[hit];
    const keep = prev.paper.source === 'europepmc' ? prev : { ...r, paper: { ...r.paper }, score: prev.score };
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

const EPMC_GRACE_MS = 6000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 最近一次合併搜尋的說明（例如某個來源太慢被略過） */
export let lastSearchNote: string | null = null;

export const combinedSource: LiteratureSource = {
  id: 'pubmed+europepmc',
  label: 'PubMed + Europe PMC（合併去重）',
  isMock: false,
  available: true,
  async search(q: SearchQuery) {
    lastSearchNote = null;
    type R = { ok: true; v: SourceResult[] } | { ok: false; e: unknown };
    const settle = (p: Promise<SourceResult[]>): Promise<R> => p.then((v) => ({ ok: true as const, v }), (e) => ({ ok: false as const, e }));
    const epP = settle(europePmcSource.search(q));
    const pm = await settle(pubmedSource.search(q));
    // PubMed 通常不到 1 秒；Europe PMC 有時要 30 秒以上。PubMed 好了之後最多再等 Europe PMC 一下，
    // 等不到就先用 PubMed 的結果（PubMed 的紀錄也帶有 PMCID，之後一樣能取開放全文）。
    const ep: R | null = pm.ok ? await Promise.race([epP, sleep(EPMC_GRACE_MS).then(() => null)]) : await epP;
    if (!pm.ok && (!ep || !ep.ok)) throw pm.e;
    if (!ep) lastSearchNote = `Europe PMC 回應太慢（超過 ${EPMC_GRACE_MS / 1000} 秒），這次先只用 PubMed 的結果`;
    else if (!ep.ok) lastSearchNote = 'Europe PMC 這次沒有回應，先只用 PubMed 的結果';
    else if (!pm.ok) lastSearchNote = 'PubMed 這次沒有回應，先只用 Europe PMC 的結果';
    return mergeResults(pm.ok ? pm.v : [], ep?.ok ? ep.v : []);
  },
};

export const SOURCES: LiteratureSource[] = [combinedSource, pubmedSource, europePmcSource, mockSource];
export { europePmcSource, mockSource, pubmedSource };
