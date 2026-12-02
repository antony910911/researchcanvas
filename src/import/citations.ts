// 從 ChatGPT 回答中抽出引用。規則式、可預期：寧可「無法判定」，也不要把一般句子誤當成文獻。
import { uid } from '../domain/types';

export interface ParsedRef {
  id: string;
  raw: string;
  doi?: string;
  pmid?: string;
  pmcid?: string;
  title?: string;
  year?: number;
  firstAuthor?: string;
  /** 編號引用 [n] */
  number?: number;
}

const DOI_RE = /\b(10\.\d{4,9}\/[^\s"'<>()[\]{}，。；、]+)/gi;
const PMID_RE = /\bPMID[:\s#]*?(\d{5,9})\b|pubmed\.ncbi\.nlm\.nih\.gov\/(\d{5,9})/gi;
const PMCID_RE = /\b(PMC\d{4,9})\b/g;
const YEAR_RE = /\b(19[5-9]\d|20[0-4]\d)\b/;
const REF_HEADING = /^\s*(?:#{1,6}\s*)?(?:\*\*)?\s*(references?|sources?|citations?|bibliography|further reading|key (?:papers|references)|參考文獻|參考資料|相關文獻|文獻來源|引用文獻|資料來源|延伸閱讀)\b.*$/i;

export const cleanDoi = (d: string) => d.replace(/[.,;:)\]*_]+$/, '').toLowerCase();

const stripMd = (s: string) => s.replace(/\*\*|__|\*|`/g, '').replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1 $2').trim();

/** 在書目字串中找標題：引號內文字，或「作者 (年份). 標題. 期刊」中年份後的第一段 */
export function titleFromCitation(line: string): string | undefined {
  const s = stripMd(line);
  const quoted = s.match(/[“"「『]([^”"」』]{15,300})[”"」』]/);
  if (quoted) return quoted[1].replace(/[.,]$/, '').trim();
  const y = s.match(/\(?\b(?:19|20)\d{2}[a-z]?\)?[.,:]?\s+(.+)/);
  if (y) {
    const after = y[1].replace(/^[.,:\s]+/, '');
    const t = after.split(/\.\s+(?=[A-Z])|\.\s*$/)[0]?.trim();
    if (t && t.split(/\s+/).length >= 4 && !/^(doi|https?|pmid)/i.test(t)) return t.replace(/[.,]$/, '');
  }
  return undefined;
}

function firstAuthorOf(line: string): string | undefined {
  const s = stripMd(line).replace(/^\s*(?:[-*•]|\[?\d+\]?[.)]?)\s*/, '');
  const m = s.match(/^([A-Z][A-Za-zÀ-ÿ'’-]+)(?:,|\s+(?:[A-Z]{1,3}\b|[A-Z]\.|et al|and|&|[A-Z][a-z]))/);
  return m?.[1];
}

function idsIn(text: string) {
  const dois = [...text.matchAll(DOI_RE)].map((m) => cleanDoi(m[1]));
  const pmids = [...text.matchAll(PMID_RE)].map((m) => m[1] ?? m[2]);
  const pmcids = [...text.matchAll(PMCID_RE)].map((m) => m[1].toUpperCase());
  return { dois, pmids, pmcids };
}

/** 是否為參考文獻列表中的一行（標題之後，或以 [n] / n. 開頭並有年份） */
function looksLikeRefLine(line: string, inRefSection: boolean): boolean {
  const s = stripMd(line);
  if (s.length < 25 || !YEAR_RE.test(s)) return false;
  if (inRefSection && /^\s*(?:[-*•]|\[?\d+\]?[.)]?)\s+/.test(s)) return true;
  if (inRefSection && /et al|,\s*[A-Z]\.|\(\d{4}\)/.test(s)) return true;
  // 不在參考文獻段落：必須是編號書目，且有 et al. 或引號標題
  return /^\s*\[\d+\]\s+/.test(s) && /et al|[“"「]/.test(s);
}

export interface ExtractedRefs {
  refs: ParsedRef[];
  /** 已被當作參考文獻列表的行號（拆主張時略過） */
  refLines: Set<number>;
}

export function extractReferences(answer: string): ExtractedRefs {
  const lines = answer.replace(/\r\n?/g, '\n').split('\n');
  const refs: ParsedRef[] = [];
  const refLines = new Set<number>();
  let inRefSection = false;
  const seen = new Set<string>();
  const add = (r: Omit<ParsedRef, 'id'>) => {
    const key = r.doi ? 'd' + r.doi : r.pmid ? 'p' + r.pmid : r.pmcid ? 'c' + r.pmcid : r.title ? 't' + r.title.toLowerCase() : 'r' + r.raw;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ id: uid(), ...r });
  };

  lines.forEach((line, i) => {
    if (REF_HEADING.test(stripMd(line)) && stripMd(line).length < 60) {
      inRefSection = true;
      refLines.add(i);
      return;
    }
    if (inRefSection && /^\s*#{1,6}\s/.test(line)) inRefSection = false;
    const { dois, pmids, pmcids } = idsIn(line);
    const isRef = looksLikeRefLine(line, inRefSection);
    const num = stripMd(line).match(/^\s*\[?(\d{1,3})\]?[.)]?\s+/)?.[1];
    const year = Number(stripMd(line).match(YEAR_RE)?.[1]) || undefined;
    if (isRef || dois.length + pmids.length + pmcids.length > 0) {
      if (isRef) refLines.add(i);
      const base = {
        raw: stripMd(line),
        title: isRef ? titleFromCitation(line) : undefined,
        year: isRef ? year : undefined,
        firstAuthor: isRef ? firstAuthorOf(line) : undefined,
        number: isRef && num ? Number(num) : undefined,
      };
      if (dois.length + pmids.length + pmcids.length === 0) add(base);
      else if (isRef) add({ ...base, doi: dois[0], pmid: pmids[0], pmcid: pmcids[0] });
      else {
        // 句中直接出現的識別碼：每個識別碼一筆
        dois.forEach((d) => add({ raw: d, doi: d }));
        pmids.forEach((p) => add({ raw: 'PMID ' + p, pmid: p }));
        pmcids.forEach((p) => add({ raw: p, pmcid: p }));
      }
    } else if (inRefSection && stripMd(line).trim() && !isRef) {
      // 參考文獻段落中非書目的行（例如說明文字）不當作文獻
    }
  });
  return { refs, refLines };
}

/** 句中的文中引用：(Smith et al., 2020)、Smith and Lee (2019)、[3] */
export function inlineMarkers(sentence: string): { authorYears: { author: string; year: number }[]; numbers: number[] } {
  const authorYears = [...sentence.matchAll(/([A-Z][A-Za-zÀ-ÿ'’-]+)(?:\s+et al\.?|\s+(?:and|&)\s+[A-Z][A-Za-z'-]+)?,?\s*\(?((?:19|20)\d{2})\)?/g)]
    .filter((m) => /et al|\(|,/.test(m[0]))
    .map((m) => ({ author: m[1], year: Number(m[2]) }));
  const numbers = [...sentence.matchAll(/\[(\d{1,3}(?:\s*[,–-]\s*\d{1,3})*)\]/g)].flatMap((m) => {
    const out: number[] = [];
    for (const part of m[1].split(/\s*,\s*/)) {
      const r = part.split(/\s*[–-]\s*/).map(Number);
      if (r.length === 2 && r[1] >= r[0] && r[1] - r[0] < 20) for (let n = r[0]; n <= r[1]; n++) out.push(n);
      else out.push(r[0]);
    }
    return out;
  });
  return { authorYears, numbers };
}
