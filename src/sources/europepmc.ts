// Europe PMC REST：搜尋（含摘要）與開放取用全文 JATS XML
// https://europepmc.org/RestfulWebService
import type { Chunk, SearchFilters, Section } from '../domain/types';
import { getJson, getText, HttpError, type FetchOptions } from './http';
import { searchTotals } from './stats';
import { sectionFromTitle } from './sections';
import type { LiteratureSource, SearchQuery, SourceResult } from './types';
import { child, children, clean, parseXml, stripTags, textOf } from './xml';

const BASE = 'https://www.ebi.ac.uk/europepmc/webservices/rest';

export interface EpmcRecord {
  id: string;
  source: string;
  pmid?: string;
  pmcid?: string;
  doi?: string;
  title: string;
  authorString?: string;
  journalInfo?: { journal?: { title?: string } };
  journalTitle?: string;
  pubYear?: string;
  abstractText?: string;
  isOpenAccess?: 'Y' | 'N';
  inEPMC?: 'Y' | 'N';
  pubTypeList?: { pubType: string[] };
}

export function buildEpmcQuery(query: string, f: SearchFilters): string {
  let q = query.trim() ? `(${query.trim()})` : '';
  if (f.yearFrom || f.yearTo) q += ` AND (PUB_YEAR:[${f.yearFrom ?? 1800} TO ${f.yearTo ?? 3000}])`;
  if (f.studyTypes.includes('review')) q += ' AND (PUB_TYPE:"review")';
  const ex = f.exclude.split(/[,，;；]+/).map((x) => x.trim()).filter(Boolean);
  if (ex.length) q += ` NOT (${ex.map((x) => (x.includes(' ') ? `"${x}"` : x)).join(' OR ')})`;
  return q;
}

/** 摘要可能含 <h4>Background</h4> 等標題：依標題切段，保留標籤在段首 */
export function splitEpmcAbstract(html: string): string[] {
  if (!html) return [];
  const parts = html.split(/<h4>(.*?)<\/h4>/i);
  if (parts.length === 1) return [stripTags(html)].filter(Boolean);
  const out: string[] = [];
  const lead = stripTags(parts[0]);
  if (lead) out.push(lead);
  for (let i = 1; i < parts.length; i += 2) {
    const body = stripTags(parts[i + 1] ?? '');
    if (body) out.push(`${stripTags(parts[i])}: ${body}`);
  }
  return out;
}

export function recordToResult(r: EpmcRecord, rank: number): SourceResult {
  const abs = splitEpmcAbstract(r.abstractText ?? '');
  const id = r.pmcid ?? r.pmid ?? r.id;
  return {
    score: 1000 - rank,
    paper: {
      source: 'europepmc',
      externalIds: { pmid: r.pmid ?? null, pmcid: r.pmcid ?? null, doi: r.doi ?? null },
      title: stripTags(r.title).replace(/\.$/, ''),
      authors: (r.authorString ?? '').replace(/\.$/, '').split(/,\s*/).filter(Boolean),
      journal: r.journalInfo?.journal?.title ?? r.journalTitle ?? '',
      year: r.pubYear ? Number(r.pubYear) : null,
      abstract: abs.join(' '),
      fullTextStatus: abs.length ? 'abstract_only' : 'none',
      isMock: false,
    },
    chunks: abs.map((text, i) => ({ section: 'abstract' as const, ordinal: i, text, page: null, xmlParagraphId: `epmc-${id}-abs${i}`, textHash: '' })),
  };
}

export async function searchEpmc(query: string, limit = 25, opts?: FetchOptions): Promise<EpmcRecord[]> {
  const p = new URLSearchParams({ query, format: 'json', resultType: 'core', pageSize: String(limit) });
  const res = await getJson<{ resultList: { result: EpmcRecord[] }; hitCount?: number; errMsg?: string }>(`${BASE}/search?${p}`, opts);
  return Object.assign(res.resultList?.result ?? [], { hitCount: res.hitCount ?? null });
}

export const europePmcSource: LiteratureSource = {
  id: 'europepmc',
  label: 'Europe PMC（含開放全文）',
  isMock: false,
  available: true,
  async search(q: SearchQuery): Promise<SourceResult[]> {
    const records = await searchEpmc(buildEpmcQuery(q.booleanQuery, q.filters), Math.min(q.limit ?? 25, 1000));
    searchTotals.europepmc = (records as EpmcRecord[] & { hitCount: number | null }).hitCount;
    return records.map(recordToResult);
  },
};

// ---------------- 全文 ----------------

export type FullTextChunk = Omit<Chunk, 'id' | 'paperId' | 'textHash'>;

const MIN_PARAGRAPH = 30;

/**
 * 解析 JATS 全文：每個 <p> 一段，章節由最外層 <sec> 標題推斷（巢狀標題若為限制／未來工作則覆寫）。
 * 表格與圖只保留標題說明（caption），並標示需回原文核對，不宣稱已解析表格數據。
 */
export function parseJatsFullText(xml: string, pmcid: string, opts: { includeAbstract: boolean }): FullTextChunk[] {
  const doc = parseXml(xml);
  const chunks: FullTextChunk[] = [];
  const push = (section: Section, text: string, id: string | null) => {
    if (text.length < MIN_PARAGRAPH) return;
    chunks.push({ section, ordinal: chunks.length, text, page: null, xmlParagraphId: id ? `${pmcid}#${id}` : `${pmcid}#p${chunks.length}` });
  };

  if (opts.includeAbstract) {
    const abs = doc.getElementsByTagName('abstract')[0];
    if (abs) for (const p of Array.from(abs.getElementsByTagName('p'))) push('abstract', textOf(p), p.getAttribute('id'));
  }

  const walk = (sec: Element, inherited: Section) => {
    const title = textOf(child(sec, 'title'));
    const own = sectionFromTitle(title, sec.getAttribute('sec-type') ?? '');
    // 巢狀小節沿用上層章節；只有「限制／未來工作」「補充資料」這類更具體的標題會覆寫
    const section: Section = inherited === 'other' || own === 'limitations' || own === 'supplementary' ? own : inherited;
    for (const el of Array.from(sec.children)) {
      if (el.tagName === 'p') push(section, textOf(el), el.getAttribute('id'));
      else if (el.tagName === 'sec') walk(el, section);
      else if (el.tagName === 'table-wrap' || el.tagName === 'fig') caption(el, section === 'other' ? 'results' : section);
      else if (el.tagName === 'list') push(section, textOf(el), el.getAttribute('id'));
    }
  };
  const caption = (el: Element, section: Section) => {
    const label = textOf(child(el, 'label'));
    const cap = textOf(child(el, 'caption'));
    if (cap) push(section, `[${label || (el.tagName === 'fig' ? 'Figure' : 'Table')} 說明，數據需回原文核對] ${cap}`, el.getAttribute('id'));
  };

  const body = doc.getElementsByTagName('body')[0];
  if (body) {
    for (const el of Array.from(body.children)) {
      if (el.tagName === 'sec') walk(el, 'other');
      else if (el.tagName === 'p') push('other', textOf(el), el.getAttribute('id'));
      else if (el.tagName === 'table-wrap' || el.tagName === 'fig') caption(el, 'results');
    }
    // 表格、圖若放在 floats-group
    const floats = doc.getElementsByTagName('floats-group')[0];
    if (floats) for (const el of Array.from(floats.children)) if (el.tagName === 'table-wrap' || el.tagName === 'fig') caption(el, 'results');
  }
  const back = doc.getElementsByTagName('back')[0];
  if (back) {
    for (const sec of children(back, 'sec')) walk(sec, 'other');
    for (const sm of Array.from(back.getElementsByTagName('supplementary-material'))) {
      const t = clean(textOf(child(sm, 'caption')) || textOf(child(sm, 'label')));
      if (t) push('supplementary', `[補充資料] ${t}`, sm.getAttribute('id'));
    }
  }
  return chunks;
}

export type FullTextOutcome =
  | { status: 'full_text'; chunks: FullTextChunk[] }
  | { status: 'not_available'; note: string }
  | { status: 'parse_failed'; note: string };

export async function fetchEpmcFullText(pmcid: string, includeAbstract: boolean, opts?: FetchOptions): Promise<FullTextOutcome> {
  let xml: string;
  try {
    xml = await getText(`${BASE}/${encodeURIComponent(pmcid)}/fullTextXML`, opts);
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return { status: 'not_available', note: 'Europe PMC 沒有此文的開放全文（可能非開放取用）' };
    throw e;
  }
  try {
    const chunks = parseJatsFullText(xml, pmcid, { includeAbstract });
    if (chunks.filter((c) => c.section !== 'abstract').length === 0) return { status: 'parse_failed', note: '全文 XML 中沒有可用的段落' };
    return { status: 'full_text', chunks };
  } catch (e) {
    return { status: 'parse_failed', note: (e as Error).message };
  }
}

// ---------------- 單篇查詢（供文獻核實使用） ----------------

export async function lookupEpmc(by: { pmid?: string; doi?: string; pmcid?: string; title?: string }): Promise<EpmcRecord[]> {
  let q: string;
  if (by.pmid) q = `EXT_ID:${by.pmid} AND SRC:MED`;
  else if (by.pmcid) q = `PMCID:${by.pmcid}`;
  else if (by.doi) q = `DOI:"${by.doi.replace(/"/g, '')}"`;
  else if (by.title) q = `TITLE:"${by.title.replace(/"/g, '')}"`;
  else return [];
  return searchEpmc(q, by.title ? 5 : 1);
}
