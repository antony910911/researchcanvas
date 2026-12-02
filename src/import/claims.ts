// 把 ChatGPT 回答拆成主張（規則式：依句子與列表項拆分，原句逐字保留）。
// M2 接上真實模型後改為語意拆分；此處的拆分結果會在介面上標示為規則拆分。
import { uid } from '../domain/types';
import { extractReferences, inlineMarkers, type ParsedRef } from './citations';

export interface SplitClaim {
  id: string;
  text: string;
  /** 明確引用的文獻（DOI / PMID / [n] / 作者年份） */
  refIds: string[];
}

const MAX_CLAIMS = 15;

const isCjk = (s: string) => /[一-鿿]/.test(s);
const longEnough = (s: string) => (isCjk(s) ? s.replace(/\s/g, '').length >= 12 : s.split(/\s+/).length >= 6);

function cleanLine(line: string): string {
  return line
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/^\s*(?:[-*•]|\d{1,2}[.)])\s+/, '')
    .replace(/\*\*|__|`/g, '')
    .trim();
}

/** 中英文句子切分（不切開小數點與縮寫 et al.、e.g.） */
export function splitSentences(text: string): string[] {
  const protectedText = text.replace(/\bet al\./g, 'et al\u0000').replace(/\b(e\.g|i\.e|vs|Fig|Eq|approx)\./gi, '$1\u0000');
  return protectedText
    .split(/(?<=[。！？!?])|(?<=\.)\s+(?=[A-Z一-鿿(（[])/)
    .map((s) => s.replace(/\u0000/g, '.').trim())
    .filter(Boolean);
}

export function splitAnswer(answer: string): { claims: SplitClaim[]; refs: ParsedRef[] } {
  const { refs, refLines } = extractReferences(answer);
  const lines = answer.replace(/\r\n?/g, '\n').split('\n');
  const sentences: string[] = [];
  lines.forEach((line, i) => {
    if (refLines.has(i)) return;
    const l = cleanLine(line);
    if (!l || /[:：]$/.test(l)) return; // 小標題、引言句
    sentences.push(...splitSentences(l));
  });

  const claims: SplitClaim[] = [];
  for (const s of sentences) {
    if (!longEnough(s)) continue;
    const refIds = new Set<string>();
    for (const r of refs) {
      if ((r.doi && s.toLowerCase().includes(r.doi)) || (r.pmid && s.includes(r.pmid)) || (r.pmcid && s.includes(r.pmcid))) refIds.add(r.id);
    }
    const { authorYears, numbers } = inlineMarkers(s);
    for (const n of numbers) {
      const r = refs.find((x) => x.number === n);
      if (r) refIds.add(r.id);
    }
    for (const ay of authorYears) {
      let r = refs.find((x) => x.firstAuthor?.toLowerCase() === ay.author.toLowerCase() && x.year === ay.year);
      if (!r) {
        // 只有文中引用、沒有完整書目：建立一筆「資訊不足」的引用，不憑空補書目
        r = refs.find((x) => !x.title && !x.doi && x.firstAuthor === ay.author && x.year === ay.year);
        if (!r) {
          r = { id: uid(), raw: `${ay.author} et al., ${ay.year}`, firstAuthor: ay.author, year: ay.year };
          refs.push(r);
        }
      }
      refIds.add(r.id);
    }
    claims.push({ id: uid(), text: s, refIds: [...refIds] });
    if (claims.length >= MAX_CLAIMS) break;
  }
  return { claims, refs };
}
