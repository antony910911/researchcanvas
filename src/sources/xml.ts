// XML 輔助：瀏覽器原生 DOMParser（測試環境使用 happy-dom）

export function parseXml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('XML 解析失敗');
  return doc;
}

/** 取元素文字並整理空白 */
export const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
export const textOf = (el: Element | null | undefined) => clean(el?.textContent);

/** 直接子元素（依標籤名） */
export const children = (el: Element, tag: string) => Array.from(el.children).filter((c) => c.tagName === tag);
export const child = (el: Element, tag: string) => children(el, tag)[0] ?? null;

/** 去除 HTML 標籤（Europe PMC abstractText 內含 <h4>、<i> 等） */
export function stripTags(html: string): string {
  return clean(
    html
      .replace(/<[^>]+>/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&'),
  );
}
