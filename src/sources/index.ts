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

export const combinedSource: LiteratureSource = {
  id: 'pubmed+europepmc',
  label: 'PubMed + Europe PMC（合併去重）',
  isMock: false,
  available: true,
  async search(q: SearchQuery) {
    const [pm, ep] = await Promise.allSettled([pubmedSource.search(q), europePmcSource.search(q)]);
    if (pm.status === 'rejected' && ep.status === 'rejected') throw pm.reason;
    return mergeResults(pm.status === 'fulfilled' ? pm.value : [], ep.status === 'fulfilled' ? ep.value : []);
  },
};

export const SOURCES: LiteratureSource[] = [combinedSource, pubmedSource, europePmcSource, mockSource];
export { europePmcSource, mockSource, pubmedSource };
