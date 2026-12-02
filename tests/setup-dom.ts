// 只提供 DOMParser（XML 解析用），保留 Node 原生 fetch
import { Window } from 'happy-dom';

if (typeof globalThis.DOMParser === 'undefined') {
  const w = new Window();
  (globalThis as unknown as { DOMParser: typeof DOMParser }).DOMParser = w.DOMParser as unknown as typeof DOMParser;
}
