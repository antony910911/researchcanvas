import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, ResearchDB, useDatabase } from '../src/db/db';
import { upsertSourceResults } from '../src/db/repo';
import { buildEpoQuery, dedupeFamilies, epoSource, MAX_TERMS, parseSearch } from '../src/sources/epo';
import { setSourceSettings, getSourceSettings } from '../src/sources/settings';
import { searchTotals } from '../src/sources/stats';
import { faultOf, parseBody, proxyEpo } from '../worker/patents';

if (typeof globalThis.localStorage === 'undefined' || typeof globalThis.localStorage?.setItem !== 'function') {
  const m = new Map<string, string>();
  (globalThis as unknown as { localStorage: unknown }).localStorage = ({ getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
}

const NOF = { yearFrom: null, yearTo: null, studyTypes: [], include: '', exclude: '' };

// 結構仿照 OPS published-data/search/biblio 的 JSON 回應（內容為測試用）
const doc = (country: string, num: string, kind: string, family: string, title: string, abs: string | null, date = '20210512') => ({
  'exchange-document': {
    '@country': country,
    '@doc-number': num,
    '@kind': kind,
    '@family-id': family,
    'bibliographic-data': {
      'publication-reference': {
        'document-id': [
          { '@document-id-type': 'docdb', country: { $: country }, 'doc-number': { $: num }, kind: { $: kind }, date: { $: date } },
          { '@document-id-type': 'epodoc', 'doc-number': { $: `${country}${num}` }, date: { $: date } },
        ],
      },
      'invention-title': [{ '@lang': 'de', $: 'Solarzelle' }, { '@lang': 'en', $: title }],
      parties: {
        applicants: {
          applicant: [
            { '@data-format': 'epodoc', 'applicant-name': { name: { $: 'ACME CORP [US]' } } },
            { '@data-format': 'original', 'applicant-name': { name: { $: 'Acme Corp.,' } } },
          ],
        },
        inventors: { inventor: { '@data-format': 'original', 'inventor-name': { name: { $: 'Lin, Mei' } } } },
      },
    },
    ...(abs ? { abstract: { '@lang': 'en', p: { $: abs } } } : {}),
  },
});
const searchRes = (total: number, docs: unknown[]) => ({
  'ops:world-patent-data': { 'ops:biblio-search': { '@total-result-count': String(total), 'ops:search-result': { 'exchange-documents': docs } } },
});

describe('EPO 檢索式', () => {
  it('PubMed 語法轉成 CQL：去掉欄位標籤、每個詞查標題與摘要', () => {
    const q = buildEpoQuery('("solar cell"[tiab] OR photovoltaic[tiab]) AND degradation[MeSH Terms]', NOF);
    expect(q).toBe('(ta="solar cell" or ta=photovoltaic) and ta=degradation');
  });
  it('年份、排除詞', () => {
    const q = buildEpoQuery('perovskite', { ...NOF, yearFrom: 2018, yearTo: 2024, exclude: 'lead, tin oxide' });
    expect(q).toBe('((ta=perovskite) not (ta=lead or ta="tin oxide")) and pd within "2018 2024"');
  });
  it('檢索詞太多時只留前面的，括號仍然成對', () => {
    const many = '(' + Array.from({ length: 30 }, (_, i) => `w${i}`).join(' OR ') + ') AND x';
    const q = buildEpoQuery(many, NOF);
    expect((q.match(/ta=/g) ?? []).length).toBe(MAX_TERMS);
    expect((q.match(/\(/g) ?? []).length).toBe((q.match(/\)/g) ?? []).length);
    expect(q).not.toMatch(/ or \)|or$/);
  });
});

describe('EPO 回應解析', () => {
  it('取英文標題與摘要、原始寫法的申請人、docdb 公開號', () => {
    const { total, docs } = parseSearch(searchRes(321, [doc('EP', '3812345', 'A1', 'F1', 'Perovskite solar cell', 'A stable cell.')]));
    expect(total).toBe(321);
    expect(docs[0].title).toBe('Perovskite solar cell');
    expect(docs[0].abstract).toBe('A stable cell.');
    expect(docs[0].patent).toMatchObject({ country: 'EP', number: '3812345', kind: 'A1', applicants: ['Acme Corp.'], inventors: ['Lin, Mei'], pubDate: '2021-05-12' });
  });
  it('只有一筆時（不是陣列）也解析得到', () => {
    const r = searchRes(1, doc('TW', '202112345', 'A', 'F9', 'Cell', null) as never);
    (r['ops:world-patent-data']['ops:biblio-search']['ops:search-result'] as { 'exchange-documents': unknown })['exchange-documents'] = doc('TW', '202112345', 'A', 'F9', 'Cell', null);
    expect(parseSearch(r).docs).toHaveLength(1);
  });
  it('同一專利家族只留一筆，優先留有摘要的', () => {
    const { docs } = parseSearch(searchRes(3, [doc('CN', '1', 'A', 'F1', 'X', null), doc('US', '2', 'A1', 'F1', 'X', 'has abstract'), doc('EP', '3', 'A1', 'F2', 'Y', 'y')]));
    const out = dedupeFamilies(docs);
    expect(out.map((d) => d.patent.country + d.patent.number)).toEqual(['US2', 'EP3']);
  });
});

describe('EPO 搜尋（經 Worker 轉送）', () => {
  let saved = getSourceSettings();
  beforeEach(() => {
    saved = getSourceSettings();
    vi.stubGlobal('location', { origin: 'https://rc.test' });
  });
  afterEach(() => {
    setSourceSettings(saved);
    vi.unstubAllGlobals();
  });

  it('沒有金鑰時提示去設定', async () => {
    setSourceSettings({ ...saved, epoKey: '', epoSecret: '' });
    await expect(epoSource.search({ booleanQuery: 'x', terms: [], filters: NOF, limit: 5 })).rejects.toThrow(/設定 → 文獻資料庫/);
  });

  it('送出金鑰與 CQL，回傳專利結果（公開號、申請人、摘要可當證據）', async () => {
    setSourceSettings({ ...saved, epoKey: 'k', epoSecret: 's' });
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify(searchRes(2, [doc('EP', '1', 'A1', 'F1', 'Alpha', 'abs one'), doc('WO', '2', 'A1', 'F2', 'Beta', null)])), { status: 200 });
    });
    const res = await epoSource.search({ booleanQuery: 'solar[tiab]', terms: [], filters: NOF, limit: 5 });
    expect(calls[0].url).toBe('https://rc.test/api/patents/epo');
    expect(calls[0].body).toMatchObject({ key: 'k', secret: 's', path: 'published-data/search/biblio', params: { q: 'ta=solar', Range: '1-8' } });
    expect(searchTotals.epo).toBe(2);
    expect(res).toHaveLength(2);
    expect(res[0].paper).toMatchObject({ source: 'epo', title: 'Alpha', journal: '專利 EP1A1 · 申請人：Acme Corp.', year: 2021 });
    expect(res[0].chunks[0]).toMatchObject({ section: 'abstract', text: 'abs one' });
    expect(res[1].paper.fullTextStatus).toBe('none');
  });

  it('查無結果時回傳空陣列；金鑰錯誤時顯示原因', async () => {
    setSourceSettings({ ...saved, epoKey: 'k', epoSecret: 's' });
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: '查無結果' }), { status: 404 }));
    expect(await epoSource.search({ booleanQuery: 'zzz', terms: [], filters: NOF, limit: 5 })).toEqual([]);
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'EPO 金鑰不正確（請檢查 Consumer Key 與 Secret）' }), { status: 401 }));
    await expect(epoSource.search({ booleanQuery: 'x', terms: [], filters: NOF, limit: 5 })).rejects.toThrow(/金鑰不正確/);
  });
});

describe('專利存進資料庫', () => {
  beforeEach(() => useDatabase(new ResearchDB(`t-${Math.random()}`)));
  it('標題一樣但公開號不同的專利不會被當成同一筆', async () => {
    const mk = (num: string) => ({
      score: 1,
      chunks: [],
      paper: { source: 'epo' as const, externalIds: { pmid: null, pmcid: null, doi: null }, title: 'Solar cell', authors: [], journal: '', year: 2020, abstract: '', fullTextStatus: 'none' as const, isMock: false, patent: { country: 'EP', number: num, kind: 'A1', familyId: null, applicants: [], inventors: [], pubDate: null } },
    });
    const a = await upsertSourceResults([mk('1'), mk('2'), mk('1')]);
    expect(new Set(a).size).toBe(2);
    expect(a[0]).toBe(a[2]);
    expect((await db.papers.get(a[0]))?.patent?.number).toBe('1');
  });
});

describe('Worker 的專利轉送', () => {
  const ok = (body: unknown, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

  it('只接受唯讀的檢索與全文路徑', () => {
    expect(() => parseBody({ key: 'k', secret: 's', path: 'published-data/search/biblio', params: { q: 'ta=x', Range: '1-25' } })).not.toThrow();
    expect(() => parseBody({ key: 'k', secret: 's', path: 'published-data/publication/docdb/EP.1234567.A1/claims' })).not.toThrow();
    expect(() => parseBody({ key: 'k', secret: 's', path: '../../auth/accesstoken' })).toThrow(/不支援/);
    expect(() => parseBody({ key: 'k', secret: 's', path: 'register/search' })).toThrow(/不支援/);
    expect(() => parseBody({ path: 'published-data/search/biblio' })).toThrow(/金鑰/);
    expect(() => parseBody({ key: 'k', secret: 's', path: 'published-data/search/biblio', params: { Range: '1-25&x=1' } })).toThrow(/Range/);
  });

  it('先換 token 再查，token 過期時自動換新', async () => {
    const seen: string[] = [];
    let n = 0;
    const f = (async (url: string, init?: RequestInit) => {
      seen.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/auth/accesstoken')) return ok({ access_token: `t${++n}`, expires_in: '1199' });
      const auth = (init?.headers as Record<string, string>).authorization;
      if (auth === 'Bearer t1') return ok('<fault><code>CLIENT.InvalidAccessToken</code><message>invalid_access_token</message></fault>', 400);
      return ok({ fine: auth });
    }) as typeof fetch;
    const r = await proxyEpo({ key: 'k2', secret: 's2', path: 'published-data/search/biblio', params: { q: 'ta=solar', Range: '1-10' } }, f);
    expect(JSON.parse(r.body)).toEqual({ fine: 'Bearer t2' });
    expect(seen[1]).toBe('GET https://ops.epo.org/3.2/rest-services/published-data/search/biblio?q=ta%3Dsolar&Range=1-10');
  });

  it('把 EPO 的錯誤翻成看得懂的訊息', async () => {
    const tokenOk = (fault: string, status: number) =>
      (async (url: string) => (url.endsWith('/auth/accesstoken') ? ok({ access_token: 'x', expires_in: 1200 }) : ok(fault, status))) as typeof fetch;
    const body = { key: 'k3', secret: 's3', path: 'published-data/search/biblio', params: { q: 'ta=x' } };
    await expect(proxyEpo(body, tokenOk('<fault><code>SERVER.EntityNotFound</code></fault>', 404))).rejects.toMatchObject({ status: 404, message: '查無結果' });
    await expect(proxyEpo(body, tokenOk('<fault><code>CLIENT.CQL</code><message>Bad syntax</message></fault>', 400))).rejects.toMatchObject({ status: 400, message: '檢索式 EPO 看不懂：Bad syntax' });
    await expect(proxyEpo(body, tokenOk('<fault><code>SERVER.QuotaPerWeek</code><message>quota exceeded</message></fault>', 403))).rejects.toMatchObject({ status: 403 });
    const badKey = (async () => ok('{"error":"invalid_client"}', 401)) as typeof fetch;
    await expect(proxyEpo({ ...body, key: 'bad' }, badKey)).rejects.toMatchObject({ status: 401 });
    expect(faultOf('<fault><code>A</code><message>B</message></fault>')).toEqual({ code: 'A', message: 'B' });
  });
});

describe('專利請求項當證據', () => {
  let saved = getSourceSettings();
  beforeEach(() => {
    useDatabase(new ResearchDB(`t-${Math.random()}`));
    saved = getSourceSettings();
    setSourceSettings({ ...saved, epoKey: 'k', epoSecret: 's' });
    vi.stubGlobal('location', { origin: 'https://rc.test' });
  });
  afterEach(() => {
    setSourceSettings(saved);
    vi.unstubAllGlobals();
  });

  it('取得全文時抓請求項，每一項一段', async () => {
    const { fetchFullTextForPaper } = await import('../src/services/fulltextService');
    const [id] = await upsertSourceResults([
      {
        score: 1,
        chunks: [{ section: 'abstract', ordinal: 0, text: 'abs', page: null, xmlParagraphId: 'a', textHash: '' }],
        paper: { source: 'epo', externalIds: { pmid: null, pmcid: null, doi: null }, title: 'Cell', authors: [], journal: '', year: 2020, abstract: 'abs', fullTextStatus: 'abstract_only', isMock: false, patent: { country: 'EP', number: '3812345', kind: 'A1', familyId: null, applicants: [], inventors: [], pubDate: null } },
      },
    ]);
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (_u: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({
        'ops:world-patent-data': { 'ftxt:fulltext-documents': { 'ftxt:fulltext-document': { claims: [
          { '@lang': 'DE', claim: { 'claim-text': [{ $: '1. Eine Zelle.' }] } },
          { '@lang': 'EN', claim: { 'claim-text': [{ $: '1. A solar cell comprising a perovskite layer.' }, { $: '2. The cell of claim 1, wherein the layer is 300 nm thick.' }] } },
        ] } } },
      }));
    });
    const r = await fetchFullTextForPaper(id);
    expect(bodies[0].path).toBe('published-data/publication/docdb/EP.3812345.A1/claims');
    expect(r).toMatchObject({ status: 'full_text', added: 2 });
    const chunks = await db.chunks.where('paperId').equals(id).sortBy('ordinal');
    expect(chunks.map((c) => c.section)).toEqual(['abstract', 'claims', 'claims']);
    expect(chunks[2].text).toMatch(/300 nm/);
  });

  it('沒有全文的專利局：留下說明，不算失敗', async () => {
    const { fetchFullTextForPaper } = await import('../src/services/fulltextService');
    const [id] = await upsertSourceResults([
      { score: 1, chunks: [], paper: { source: 'epo', externalIds: { pmid: null, pmcid: null, doi: null }, title: 'X', authors: [], journal: '', year: 2020, abstract: '', fullTextStatus: 'none', isMock: false, patent: { country: 'CN', number: '1', kind: 'A', familyId: null, applicants: [], inventors: [], pubDate: null } } },
    ]);
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: '查無結果' }), { status: 404 }));
    const r = await fetchFullTextForPaper(id);
    expect(r.status).toBe('none');
    expect(r.note).toMatch(/Espacenet/);
  });
});
