// 正規化並保留「正規化字元 → 原文位置」映射，讓比對成功後能回到原文高亮。

export interface Normalized {
  text: string;
  /** map[i] = 正規化字串第 i 個字元在原文中的位置 */
  map: number[];
}

const QUOTES: Record<string, string> = {
  '‘': "'", '’': "'", '“': '"', '”': '"', '–': '-', '—': '-', '−': '-',
};

export function normalizeWithMap(src: string): Normalized {
  let text = '';
  const map: number[] = [];
  let prevSpace = true; // 去除開頭空白
  for (let i = 0; i < src.length; i++) {
    let ch = src[i].normalize('NFKC').toLowerCase();
    ch = QUOTES[ch] ?? ch;
    if (/\s/.test(ch)) {
      if (prevSpace) continue;
      text += ' ';
      map.push(i);
      prevSpace = true;
      continue;
    }
    for (const c of ch) {
      text += c;
      map.push(i);
    }
    prevSpace = false;
  }
  if (text.endsWith(' ')) {
    text = text.slice(0, -1);
    map.pop();
  }
  return { text, map };
}

/** 在原文中尋找引文；找到回傳原文的 [start, end)，否則 null */
export function locateQuote(source: string, quote: string): { start: number; end: number } | null {
  const q = normalizeWithMap(quote).text;
  if (q.length < 8) return null; // 太短的引文不足以當證據
  const n = normalizeWithMap(source);
  const at = n.text.indexOf(q);
  if (at < 0) return null;
  return { start: n.map[at], end: n.map[at + q.length - 1] + 1 };
}
