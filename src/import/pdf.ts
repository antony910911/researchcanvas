// 讀 PDF 內文：用 pdf.js 取出每頁的文字，再組回段落、辨認章節、去掉頁首頁尾與參考文獻。
// 只讀「PDF 裡本來就有的文字」；掃描檔（圖片）讀不到字，會回報給使用者，不做 OCR、不猜內容。
import type { Section } from '../domain/types';
import { sectionFromTitle } from '../sources/sections';

export interface PdfLine {
  page: number;
  text: string;
  /** 字高（用來猜標題） */
  size: number;
  /** 和上一行的垂直距離（同一頁；換頁或第一行為 null） */
  gap: number | null;
}

export interface PdfParagraph {
  section: Section;
  page: number;
  text: string;
}

export interface ParsedPdf {
  pages: number;
  title: string;
  doi: string | null;
  paragraphs: PdfParagraph[];
}

const HEADING =
  /^(?:(?:\d{1,2}|[IVX]{1,4})(?:\.\d{1,2})*\.?\s+)?(abstract|summary|introduction|background|literature review|materials?\s*(?:and|&)\s*methods?|methods?|methodology|experimental(?: section| procedures?| methods?)?|results?(?:\s*(?:and|&)\s*discussion)?|discussion|conclusions?|concluding remarks|limitations?|references|bibliography|literature cited|acknowledge?ments?|funding|declaration of competing interest|conflicts? of interest|author contributions?|supplementary (?:material|data|information)|appendix)\b[:.]?\s*$/i;

const STOP = /^(references|bibliography|literature cited|acknowledge?ments?|funding|declaration of competing interest|conflicts? of interest|author contributions?)$/i;

/** 文字中的第一個 DOI（去掉結尾標點） */
export function findDoi(text: string): string | null {
  const m = text.match(/\b(10\.\d{4,9}\/[^\s"<>]+)/);
  if (!m) return null;
  return m[1].replace(/[).,;\]]+$/, '').toLowerCase();
}

/** 頁首頁尾：同一行文字（數字當成相同）出現在一半以上的頁面 */
function repeatedLines(lines: PdfLine[], pages: number): Set<string> {
  if (pages < 3) return new Set();
  const seen = new Map<string, Set<number>>();
  for (const l of lines) {
    const k = l.text.replace(/\d+/g, '#').trim();
    if (k.length > 120) continue;
    seen.set(k, (seen.get(k) ?? new Set()).add(l.page));
  }
  return new Set([...seen].filter(([, ps]) => ps.size >= Math.max(3, pages / 2)).map(([k]) => k));
}

/** 一般行距：最常出現的行距（取到 0.5pt）；同樣常見時取較小的 */
function commonGap(xs: number[]): number {
  const count = new Map<number, number>();
  for (const x of xs) {
    const k = Math.round(x * 2) / 2;
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  let best = 0;
  let n = 0;
  for (const [k, c] of count) if (c > n || (c === n && k < best)) [best, n] = [k, c];
  return best;
}

function joinLine(prev: string, next: string): string {
  // 行尾斷字：「diges-」+「tion」→「digestion」（下一行小寫開頭才合併）
  if (/[A-Za-z]-$/.test(prev) && /^[a-z]/.test(next)) return prev.slice(0, -1) + next;
  // 中日文之間不加空白
  if (/[　-鿿]$/.test(prev) && /^[　-鿿]/.test(next)) return prev + next;
  return prev + ' ' + next;
}

const MAX_PARA = 1600;

/** 太長的段落在句號處切開，方便檢索與引用 */
function splitLong(text: string): string[] {
  if (text.length <= MAX_PARA) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > MAX_PARA) {
    const cut = rest.lastIndexOf('. ', MAX_PARA);
    const at = cut > MAX_PARA / 3 ? cut + 1 : MAX_PARA;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/** 把一行一行的文字組回段落，並標上章節 */
export function linesToParagraphs(lines: PdfLine[], pages: number): PdfParagraph[] {
  const skip = repeatedLines(lines, pages);
  const body = lines.filter((l) => l.text.trim() && !skip.has(l.text.replace(/\d+/g, '#').trim()) && !/^\d{1,4}$/.test(l.text.trim()));
  const lineGap = commonGap(body.map((l) => l.gap ?? 0).filter((g) => g > 0)) || 12;

  const out: PdfParagraph[] = [];
  let section: Section = 'other';
  let cur: { page: number; text: string } | null = null;
  let stopped = false;
  const flush = () => {
    if (cur && cur.text.trim().length >= 40) {
      for (const t of splitLong(cur.text.replace(/\s+/g, ' ').trim())) out.push({ section, page: cur.page, text: t });
    }
    cur = null;
  };

  for (const l of body) {
    const text = l.text.replace(/\s+/g, ' ').trim();
    const head = text.length < 80 ? text.match(HEADING) : null;
    if (head) {
      flush();
      const name = head[1].toLowerCase();
      if (STOP.test(name)) {
        stopped = true;
        continue;
      }
      // 參考文獻之後如果又出現正文章節（例如附錄），繼續收
      stopped = false;
      section = sectionFromTitle(name);
      continue;
    }
    if (stopped) continue;
    // 「Abstract: 本文…」這種標題和內文同一行
    const inline = text.match(/^(abstract|summary)\s*[:.—-]\s*(.+)$/i);
    if (inline) {
      flush();
      section = 'abstract';
      cur = { page: l.page, text: inline[2] };
      continue;
    }
    // 同一欄行距明顯變大 → 新段落；換頁或換欄時，上一段已在句號結束才算新段落
    const newPara = !cur || (l.gap !== null && l.gap > lineGap * 1.6) || (l.gap === null && /[.!?。]$/.test(cur.text));
    if (newPara) {
      flush();
      cur = { page: l.page, text };
    } else {
      cur!.text = joinLine(cur!.text, text);
    }
  }
  flush();
  return out;
}

/** 第一頁字最大的幾行當標題 */
export function guessTitle(lines: PdfLine[]): string {
  const first = lines.filter((l) => l.page === 1 && l.text.trim().length > 3);
  if (!first.length) return '';
  const max = Math.max(...first.map((l) => l.size));
  const idx = first.findIndex((l) => l.size >= max * 0.95);
  const parts: string[] = [];
  for (let i = idx; i < first.length && first[i].size >= max * 0.95 && parts.join(' ').length < 300; i++) parts.push(first[i].text.trim());
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

// ---------- pdf.js ----------

interface TextItem {
  str: string;
  transform: number[];
  height: number;
  hasEOL?: boolean;
}

/** 依 pdf.js 給的順序（大多就是閱讀順序，雙欄也會先讀完左欄）把文字組成一行一行 */
export function itemsToLines(page: number, items: TextItem[]): PdfLine[] {
  const lines: PdfLine[] = [];
  let text = '';
  let y: number | null = null;
  let size = 0;
  let lastY: number | null = null;
  const push = () => {
    if (text.trim()) {
      lines.push({ page, text: text.trim(), size, gap: lastY === null || y === null ? null : Math.abs(lastY - y) });
      lastY = y;
    }
    text = '';
    size = 0;
  };
  for (const it of items) {
    const iy = it.transform[5];
    const h = it.height || Math.abs(it.transform[3]) || 0;
    if (y !== null && text && Math.abs(iy - y) > Math.max(2, h * 0.6)) push();
    if (!text) y = iy;
    text += it.str;
    size = Math.max(size, h);
    if (it.hasEOL) push();
  }
  push();
  // 回到上方（換欄）時距離不算行距
  for (let i = 1; i < lines.length; i++) {
    const g = lines[i].gap;
    if (g !== null && g > 200) lines[i].gap = null;
  }
  return lines;
}

let pdfjsPromise: Promise<typeof import('pdfjs-dist')> | null = null;

function loadPdfjs() {
  pdfjsPromise ??= (async () => {
    const pdfjs = await import('pdfjs-dist');
    const worker = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
    pdfjs.GlobalWorkerOptions.workerSrc = worker;
    return pdfjs;
  })();
  return pdfjsPromise;
}

/** 讀一個 PDF：回傳頁數、猜到的標題、DOI 與段落 */
export async function parsePdf(data: ArrayBuffer): Promise<ParsedPdf> {
  const pdfjs = await loadPdfjs();
  let doc;
  try {
    doc = await pdfjs.getDocument({ data: new Uint8Array(data.slice(0)) }).promise;
  } catch (e) {
    const msg = (e as Error).message ?? '';
    throw new Error(/password/i.test(msg) ? '這個 PDF 有密碼保護，請先解除再匯入' : `無法開啟 PDF：${msg}`);
  }
  const lines: PdfLine[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    lines.push(...itemsToLines(p, content.items.filter((i): i is TextItem & typeof i => 'str' in i)));
    page.cleanup();
  }
  let metaTitle = '';
  try {
    const meta = await doc.getMetadata();
    metaTitle = String((meta.info as { Title?: string })?.Title ?? '').trim();
  } catch {
    /* 沒有中繼資料 */
  }
  await doc.destroy();
  const head = lines.filter((l) => l.page <= 2).map((l) => l.text).join(' ');
  const title = metaTitle.length > 15 && !/^(untitled|microsoft word|document)/i.test(metaTitle) && !/\.(docx?|pdf)$/i.test(metaTitle) ? metaTitle : guessTitle(lines);
  return { pages: doc.numPages, title, doi: findDoi(head), paragraphs: linesToParagraphs(lines, doc.numPages) };
}
