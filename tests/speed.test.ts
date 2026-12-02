import './setup-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { combinedSource, europePmcSource, lastSearchNote, openAlexSource, pubmedSource } from '../src/sources';
import { MIN_INTERVAL, request } from '../src/sources/http';
import type { SourceResult } from '../src/sources/types';

const rec = (pmid: string, source: 'pubmed' | 'europepmc' | 'openalex'): SourceResult => ({
  score: 0,
  chunks: [],
  paper: { source, externalIds: { pmid, pmcid: null, doi: null }, title: 'T' + pmid, authors: [], journal: '', year: 2020, abstract: '', fullTextStatus: 'none', isMock: false },
});
const q = { booleanQuery: 'x', terms: [], filters: { yearFrom: null, yearTo: null, studyTypes: [], include: '', exclude: '' } };

// OpenAlex 預設回空結果（個別測試再覆寫），避免測試連網
beforeEach(() => {
  vi.spyOn(openAlexSource, 'search').mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('搜尋速度', () => {
  it('同一主機的請求依間隔送出，但不必等上一個回來', async () => {
    MIN_INTERVAL['slow.test'] = 50;
    const starts: number[] = [];
    const t0 = Date.now();
    const fetchImpl = (async () => {
      starts.push(Date.now() - t0);
      await new Promise((r) => setTimeout(r, 300)); // 每個請求要 300ms
      return new Response('ok');
    }) as unknown as typeof fetch;
    await Promise.all([1, 2, 3, 4].map(() => request('https://slow.test/a', {}, { fetchImpl })));
    const total = Date.now() - t0;
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(45); // 仍有間隔
    expect(total).toBeLessThan(800); // 依序執行要 1200ms 以上
  });

  it('Europe PMC 太慢時，先用 PubMed 的結果並說明', async () => {
    vi.useFakeTimers();
    vi.spyOn(pubmedSource, 'search').mockResolvedValue([rec('1', 'pubmed'), rec('2', 'pubmed')]);
    vi.spyOn(europePmcSource, 'search').mockImplementation(() => new Promise((r) => setTimeout(() => r([rec('3', 'europepmc')]), 40000)));
    const p = combinedSource.search(q);
    await vi.advanceTimersByTimeAsync(18100);
    const r = await p;
    expect(r.map((x) => x.paper.externalIds.pmid)).toEqual(['1', '2']);
    expect(lastSearchNote).toMatch(/Europe PMC 超過 \d+ 秒沒回應/);
  });

  it('Europe PMC 及時回來就合併兩邊', async () => {
    vi.spyOn(pubmedSource, 'search').mockResolvedValue([rec('1', 'pubmed')]);
    vi.spyOn(europePmcSource, 'search').mockResolvedValue([rec('1', 'europepmc'), rec('3', 'europepmc')]);
    const r = await combinedSource.search(q);
    expect(r.map((x) => x.paper.externalIds.pmid).sort()).toEqual(['1', '3']);
    expect(lastSearchNote).toBeNull();
  });

  it('三個資料庫合併去重後，總數不超過選的篇數', async () => {
    vi.spyOn(pubmedSource, 'search').mockResolvedValue([rec('1', 'pubmed'), rec('2', 'pubmed')]);
    vi.spyOn(europePmcSource, 'search').mockResolvedValue([rec('2', 'europepmc'), rec('3', 'europepmc'), rec('4', 'europepmc')]);
    vi.spyOn(openAlexSource, 'search').mockResolvedValue([rec('4', 'openalex'), rec('5', 'openalex'), rec('6', 'openalex')]);
    const all = await combinedSource.search({ ...q, limit: 20 });
    expect(all.map((x) => x.paper.externalIds.pmid).sort()).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(all.find((x) => x.paper.externalIds.pmid === '4')!.paper.source).toBe('europepmc');
    const few = await combinedSource.search({ ...q, limit: 3 });
    expect(few).toHaveLength(3);
  });

  it('PubMed、Europe PMC 都失敗時仍用 OpenAlex', async () => {
    vi.spyOn(pubmedSource, 'search').mockRejectedValue(new Error('down'));
    vi.spyOn(europePmcSource, 'search').mockRejectedValue(new Error('down'));
    vi.spyOn(openAlexSource, 'search').mockResolvedValue([rec('9', 'openalex')]);
    const r = await combinedSource.search(q);
    expect(r).toHaveLength(1);
    expect(lastSearchNote).toMatch(/PubMed.*Europe PMC/);
  });

  it('PubMed 失敗時等 Europe PMC', async () => {
    vi.spyOn(pubmedSource, 'search').mockRejectedValue(new Error('down'));
    vi.spyOn(europePmcSource, 'search').mockResolvedValue([rec('3', 'europepmc')]);
    const r = await combinedSource.search(q);
    expect(r).toHaveLength(1);
    expect(lastSearchNote).toMatch(/PubMed 這次沒有回應/);
  });
});

describe('大量篇數', () => {
  it('PubMed 超過 200 篇時分批取書目', async () => {
    const { fetchPubmedByIds } = await import('../src/sources/pubmed');
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => {
      urls.push(u);
      return new Response('<PubmedArticleSet></PubmedArticleSet>');
    }));
    const ids = Array.from({ length: 450 }, (_, i) => String(i + 1));
    await fetchPubmedByIds(ids);
    expect(urls).toHaveLength(3);
    expect(urls[2]).toContain('id=401,');
    vi.unstubAllGlobals();
  });
});
