// 共用的簡易文字處理（M0 詞彙檢索用；M2 改為 BM25 + 向量混合檢索）

const STOP = new Set(
  'a an the of and or in on for to with by from is are was were be been as at that this which what how why when do does can could should would into than then their its using use used based between'.split(
    ' ',
  ),
);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFKC')
    .split(/[^a-z0-9%\u4e00-\u9fff-]+/)
    .filter((t) => t.length > 1 && !STOP.has(t));
}

/** 詞幹化（極簡）：去掉英文複數 s */
export const stem = (t: string) => (t.length > 4 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t);

export function termHits(text: string, terms: string[]): number {
  const toks = tokenize(text).map(stem);
  const lower = text.toLowerCase();
  let hits = 0;
  for (const term of terms) {
    const t = term.toLowerCase().trim();
    if (!t) continue;
    if (t.includes(' ')) {
      if (lower.includes(t)) hits += 2;
    } else if (toks.includes(stem(t))) {
      hits += 1;
    }
  }
  return hits;
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
