// EPO Open Patent Services（OPS）：歐洲專利局的免費專利 API，收錄全球 100 多個專利局（含美國、中國、日本、台灣、歐洲、WIPO）。
// 需要免費註冊（developers.epo.org）取得 Consumer Key / Secret，每週 4 GB 免費流量。
// OPS 不開放瀏覽器跨網域呼叫，所以經由本 App 自己的 Worker（/api/patents/epo）轉送；金鑰只送到 Worker 與 EPO。
// https://www.epo.org/en/searching-for-patents/data/web-services/ops
import type { PatentInfo, SearchFilters } from '../domain/types';
import { getSyncSettings, apiBase } from '../sync/settings';
import { HttpError, request } from './http';
import { getSourceSettings } from './settings';
import { searchTotals } from './stats';
import type { LiteratureSource, SearchQuery, SourceResult } from './types';

/** OPS 一次最多回 100 筆、一個檢索最多翻到第 2000 筆 */
const PAGE = 100;
const MAX = 2000;
/** OPS 的檢索式有長度限制（大約 20 個檢索詞），太長時只保留前面的 */
export const MAX_TERMS = 20;

export const EPO_NO_KEY_MSG = 'EPO 專利資料庫需要免費金鑰：到「設定 → 文獻資料庫」填 EPO OPS 的 Consumer Key 與 Secret';

// ---- 檢索式 ----

type Tok = { t: 'term'; v: string } | { t: 'op'; v: 'and' | 'or' | 'not' } | { t: '(' } | { t: ')' };

function tokenize(q: string): Tok[] {
  const out: Tok[] = [];
  const re = /"([^"]+)"|(\()|(\))|([^\s()"]+)/g;
  for (const m of q.matchAll(re)) {
    if (m[1] !== undefined) out.push({ t: 'term', v: m[1].trim() });
    else if (m[2]) out.push({ t: '(' });
    else if (m[3]) out.push({ t: ')' });
    else {
      const w = m[4];
      const up = w.toUpperCase();
      if (up === 'AND' || up === 'OR' || up === 'NOT') out.push({ t: 'op', v: up.toLowerCase() as 'and' | 'or' | 'not' });
      else out.push({ t: 'term', v: w });
    }
  }
  // 連續兩個詞中間沒有運算子時，視為 AND（PubMed 的習慣）；相鄰的單字合併成片語比較準
  const merged: Tok[] = [];
  for (const k of out) {
    const prev = merged[merged.length - 1];
    if (k.t === 'term' && prev?.t === 'term') {
      prev.v = `${prev.v} ${k.v}`;
      continue;
    }
    if (k.t === '(' && prev && (prev.t === 'term' || prev.t === ')')) merged.push({ t: 'op', v: 'and' });
    merged.push(k);
  }
  return merged;
}

const cqlTerm = (v: string) => {
  const clean = v.replace(/["\\]/g, '').trim();
  return /\s/.test(clean) ? `ta="${clean}"` : `ta=${clean}`;
};

/**
 * PubMed 語法 → OPS 的 CQL：去掉 [tiab]、[MeSH] 等欄位標籤，每個詞改成 ta=（標題或摘要），
 * AND／OR／NOT 與括號照用。檢索詞超過 OPS 上限時，只保留前面的詞。
 */
export function buildEpoQuery(booleanQuery: string, f: SearchFilters): string {
  const toks = tokenize(booleanQuery.replace(/\[[^\]]*\]/g, ' '));
  let count = 0;
  const parts: string[] = [];
  for (const k of toks) {
    if (k.t === 'term') {
      if (count >= MAX_TERMS) break;
      count++;
      parts.push(cqlTerm(k.v));
    } else if (k.t === 'op') parts.push(k.v);
    else parts.push(k.t);
  }
  // 被截斷時：去掉結尾多出來的運算子，補齊括號
  while (parts.length && /^(and|or|not|\()$/.test(parts[parts.length - 1])) parts.pop();
  let depth = 0;
  for (const p of parts) depth += p === '(' ? 1 : p === ')' ? -1 : 0;
  while (depth-- > 0) parts.push(')');
  let q = parts.join(' ').replace(/\( /g, '(').replace(/ \)/g, ')');
  if (!q) q = 'ta=patent';
  const ex = f.exclude.split(/[,，;；]+/).map((x) => x.trim()).filter(Boolean).slice(0, 5);
  if (ex.length) q = `(${q}) not (${ex.map(cqlTerm).join(' or ')})`;
  const { yearFrom, yearTo } = f;
  if (yearFrom || yearTo) q = `(${q}) and pd within "${yearFrom ?? 1900} ${yearTo ?? new Date().getFullYear()}"`;
  return q;
}

// ---- 呼叫 Worker 轉送 ----

export interface EpoCreds {
  key: string;
  secret: string;
}

export function epoCreds(): EpoCreds | null {
  const s = getSourceSettings();
  const key = s.epoKey.trim();
  const secret = s.epoSecret.trim();
  return key && secret ? { key, secret } : null;
}

/** Worker 的網址：有設定同步伺服器時用它，否則用同一個網站（正式站就是 Worker 本身） */
export const patentProxyUrl = () => `${apiBase(getSyncSettings()) || globalThis.location?.origin || ''}/api/patents/epo`;

/** 透過 Worker 呼叫 OPS；path 例如 published-data/search/biblio。查無結果時回傳 null */
export async function opsCall<T>(path: string, params: Record<string, string>, creds: EpoCreds): Promise<T | null> {
  let text: string;
  try {
    text = await request(
      patentProxyUrl(),
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...creds, path, params }) },
      { timeoutMs: 30000, retryDelay: (e) => (e.status === 429 || e.status === 403 || e.status === 401 ? -1 : null) },
    );
  } catch (e) {
    if (e instanceof HttpError) {
      let msg = '';
      try {
        msg = (JSON.parse(e.body) as { error?: string }).error ?? '';
      } catch {
        /* ignore */
      }
      if (e.status === 404 && /查無|not ?found|no results/i.test(msg)) return null;
      if (e.status === 404 && !msg) throw new Error('這個網站沒有專利轉送服務（需要部署新版的 Research Canvas Worker）');
      throw new Error(msg ? `EPO：${msg}` : `EPO 回應 ${e.status}`);
    }
    throw e;
  }
  return JSON.parse(text) as T;
}

// ---- 解析 OPS 的 JSON ----

type J = Record<string, unknown>;
const arr = <T = J>(x: unknown): T[] => (x === undefined || x === null ? [] : Array.isArray(x) ? (x as T[]) : [x as T]);
const txt = (x: unknown): string => {
  if (x === undefined || x === null) return '';
  if (typeof x === 'string' || typeof x === 'number') return String(x);
  if (Array.isArray(x)) return x.map(txt).filter(Boolean).join(' ');
  const o = x as J;
  if ('$' in o) return txt(o.$);
  if ('p' in o) return txt(o.p);
  return '';
};
const pickLang = (items: J[], get: (i: J) => string): string => {
  const en = items.find((i) => i['@lang'] === 'en');
  const pick = en ?? items[0];
  return pick ? get(pick).replace(/\s+/g, ' ').trim() : '';
};
/** 申請人、發明人：OPS 同時給 epodoc（大寫、去標點）與 original 兩種寫法，取 original，沒有才用 epodoc */
function names(list: J[], key: string): string[] {
  const orig = list.filter((x) => x['@data-format'] === 'original');
  const use = orig.length ? orig : list;
  const out = use.map((x) => txt((x[key] as J | undefined)?.name).replace(/,\s*$/, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  return [...new Set(out)];
}
const fmtDate = (d: string) => (/^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : d || null);

export interface EpoDoc {
  patent: PatentInfo;
  title: string;
  abstract: string;
}

export function parseExchangeDoc(doc: J): EpoDoc | null {
  const bib = (doc['bibliographic-data'] ?? {}) as J;
  const ids = arr((bib['publication-reference'] as J | undefined)?.['document-id']);
  const docdb = ids.find((i) => i['@document-id-type'] === 'docdb') ?? {};
  const country = txt(docdb.country) || String(doc['@country'] ?? '');
  const number = txt(docdb['doc-number']) || String(doc['@doc-number'] ?? '');
  const kind = txt(docdb.kind) || String(doc['@kind'] ?? '');
  if (!country || !number) return null;
  const date = txt(docdb.date) || txt(ids.find((i) => txt(i.date))?.date);
  const title = pickLang(arr(bib['invention-title']), txt);
  const abstract = pickLang(arr(doc.abstract), txt);
  const parties = (bib.parties ?? {}) as J;
  return {
    title,
    abstract,
    patent: {
      country,
      number,
      kind,
      familyId: doc['@family-id'] ? String(doc['@family-id']) : null,
      applicants: names(arr((parties.applicants as J | undefined)?.applicant), 'applicant-name'),
      inventors: names(arr((parties.inventors as J | undefined)?.inventor), 'inventor-name'),
      pubDate: fmtDate(date),
    },
  };
}

/** 顯示用的專利號：EP 1234567 A1 → EP1234567A1 */
export const patentNumber = (p: PatentInfo) => `${p.country}${p.number}${p.kind}`;
export const espacenetUrl = (p: PatentInfo) => `https://worldwide.espacenet.com/patent/search?q=pn%3D${encodeURIComponent(p.country + p.number + p.kind)}`;

export function epoDocToResult(d: EpoDoc, rank: number): SourceResult {
  const pn = patentNumber(d.patent);
  const year = d.patent.pubDate ? Number(d.patent.pubDate.slice(0, 4)) || null : null;
  return {
    score: 1000 - rank,
    paper: {
      source: 'epo',
      externalIds: { pmid: null, pmcid: null, doi: null },
      title: d.title || `（無英文標題）${pn}`,
      authors: d.patent.inventors,
      journal: `專利 ${pn}${d.patent.applicants.length ? ` · 申請人：${d.patent.applicants.slice(0, 3).join('、')}` : ''}`,
      year,
      abstract: d.abstract,
      fullTextStatus: d.abstract ? 'abstract_only' : 'none',
      isMock: false,
      patent: d.patent,
    },
    chunks: d.abstract ? [{ section: 'abstract', ordinal: 0, text: d.abstract, page: null, xmlParagraphId: `epo-${pn}-abs`, textHash: '' }] : [],
  };
}

interface SearchResponse {
  'ops:world-patent-data'?: {
    'ops:biblio-search'?: {
      '@total-result-count'?: string;
      'ops:search-result'?: { 'exchange-documents'?: unknown };
    };
  };
}

export function parseSearch(res: SearchResponse | null): { total: number; docs: EpoDoc[] } {
  const bs = res?.['ops:world-patent-data']?.['ops:biblio-search'];
  const total = Number(bs?.['@total-result-count'] ?? 0) || 0;
  const docs: EpoDoc[] = [];
  for (const ed of arr(bs?.['ops:search-result']?.['exchange-documents'])) {
    for (const d of arr(ed['exchange-document'])) {
      const p = parseExchangeDoc(d);
      if (p) docs.push(p);
    }
  }
  return { total, docs };
}

/** 同一個專利家族（同一發明在不同國家的申請）只留一筆：優先留有英文摘要的 */
export function dedupeFamilies(docs: EpoDoc[]): EpoDoc[] {
  const out: EpoDoc[] = [];
  const at = new Map<string, number>();
  for (const d of docs) {
    const fam = d.patent.familyId;
    const i = fam ? at.get(fam) : undefined;
    if (i === undefined) {
      if (fam) at.set(fam, out.length);
      out.push(d);
    } else if (!out[i].abstract && d.abstract) out[i] = d;
  }
  return out;
}

// ---- 請求項（全文）----

/** 只有部分專利局（EP、WO、AT、CA、CH、GB、ES 等）在 OPS 提供全文；其他回傳 null */
export async function fetchEpoClaims(p: PatentInfo, creds: EpoCreds): Promise<string[] | null> {
  const ref = `${p.country}.${p.number}.${p.kind}`;
  const res = await opsCall<J>(`published-data/publication/docdb/${ref}/claims`, {}, creds);
  if (!res) return null;
  const docs = arr(((res['ops:world-patent-data'] as J | undefined)?.['ftxt:fulltext-documents'] as J | undefined)?.['ftxt:fulltext-document']);
  const claimsSets = docs.flatMap((d) => arr(d.claims));
  const set = claimsSets.find((c) => c['@lang'] === 'EN') ?? claimsSets.find((c) => String(c['@lang']).toLowerCase() === 'en') ?? claimsSets[0];
  if (!set) return null;
  const texts = arr(set.claim).flatMap((c) => arr(c['claim-text']).map(txt));
  // 有些專利把所有請求項放在同一段，用「1. … 2. …」分開
  const split = texts.length === 1 ? texts[0].split(/\s(?=\d{1,3}\s?\.\s+[A-Z])/) : texts;
  return split.map((t) => t.replace(/\s+/g, ' ').trim()).filter((t) => t.length > 3);
}

export const epoSource: LiteratureSource = {
  id: 'epo',
  label: 'EPO 專利（全球專利，需免費金鑰）',
  isMock: false,
  available: true,
  async search(q: SearchQuery): Promise<SourceResult[]> {
    const creds = epoCreds();
    if (!creds) throw new Error(EPO_NO_KEY_MSG);
    const limit = Math.min(q.limit ?? 25, MAX);
    const cql = buildEpoQuery(q.booleanQuery, q.filters);
    const docs: EpoDoc[] = [];
    // 同一家族會重複出現，多拿一點再去重
    const want = Math.min(MAX, Math.ceil(limit * 1.5));
    for (let start = 1; start <= want; start += PAGE) {
      const end = Math.min(start + PAGE - 1, want);
      const res = await opsCall<SearchResponse>('published-data/search/biblio', { q: cql, Range: `${start}-${end}` }, creds);
      const { total, docs: page } = parseSearch(res);
      if (start === 1) searchTotals.epo = total;
      docs.push(...page);
      if (page.length < end - start + 1 || end >= total) break;
    }
    return dedupeFamilies(docs)
      .slice(0, limit)
      .map((d, i) => epoDocToResult(d, i));
  },
};
