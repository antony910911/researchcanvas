import './setup-dom';
// 真實 API 連線測試（預設略過）：LIVE=1 npx vitest run tests/live.test.ts
import { describe, expect, it } from 'vitest';
import { fetchEpmcFullText, europePmcSource, lookupEpmc } from '../src/sources/europepmc';
import { combinedSource } from '../src/sources';
import { pubmedSource } from '../src/sources/pubmed';

const filters = { yearFrom: 2018, yearTo: null, studyTypes: [], include: '', exclude: '' };
const q = { booleanQuery: '"volatile fatty acids" AND "anaerobic digestion" AND (soft sensor OR machine learning)', terms: [], filters, limit: 5 };

describe.skipIf(!process.env.LIVE)('live APIs', () => {
  it('PubMed search', async () => {
    const r = await pubmedSource.search(q);
    console.log(r.map((x) => [x.paper.externalIds, x.paper.year, x.paper.title.slice(0, 60), x.chunks.length]));
    expect(r.length).toBeGreaterThan(0);
    expect(r[0].paper.externalIds.pmid).toMatch(/^\d+$/);
  }, 30000);
  it('Europe PMC search + full text', async () => {
    const r = await europePmcSource.search({ ...q, booleanQuery: q.booleanQuery + ' AND OPEN_ACCESS:y' });
    console.log(r.map((x) => [x.paper.externalIds, x.paper.title.slice(0, 60), x.chunks.length]));
    const withPmc = r.find((x) => x.paper.externalIds.pmcid)!;
    const ft = await fetchEpmcFullText(withPmc.paper.externalIds.pmcid!, false);
    expect(ft.status).toBe('full_text');
    if (ft.status === 'full_text') {
      const counts: Record<string, number> = {};
      ft.chunks.forEach((c) => (counts[c.section] = (counts[c.section] ?? 0) + 1));
      console.log(withPmc.paper.externalIds.pmcid, counts, ft.chunks.find((c) => c.section === 'methods')?.text.slice(0, 200));
    }
  }, 120000);
  it('combined + lookup', async () => {
    const r = await combinedSource.search(q);
    console.log('combined', r.length, r.map((x) => x.paper.source));
    const l = await lookupEpmc({ doi: '10.2166/wst.2020.026' });
    expect(l[0]?.pmid).toBe('32644966');
  }, 120000);
});
