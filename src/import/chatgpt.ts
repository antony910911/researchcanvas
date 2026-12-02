// 解析 ChatGPT 對話：官方匯出檔（conversations.json）或直接貼上的文字。
// 原文逐字保留，不做任何改寫。

export interface Turn {
  role: 'user' | 'assistant';
  text: string;
}

export interface Conversation {
  title: string;
  turns: Turn[];
  createdAt: number | null;
}

interface ExportNode {
  id?: string;
  parent?: string | null;
  children?: string[];
  message?: {
    author?: { role?: string };
    content?: { content_type?: string; parts?: unknown[]; text?: string };
    create_time?: number | null;
  } | null;
}
interface ExportConversation {
  title?: string;
  create_time?: number;
  current_node?: string;
  mapping?: Record<string, ExportNode>;
}

function nodeText(n: ExportNode): string {
  const c = n.message?.content;
  if (!c) return '';
  if (Array.isArray(c.parts)) return c.parts.filter((p): p is string => typeof p === 'string').join('\n').trim();
  return typeof c.text === 'string' ? c.text.trim() : '';
}

/** 解析一段匯出的對話：從 current_node 沿 parent 往回走，得到目前分支的完整輪次 */
export function parseExportConversation(c: ExportConversation): Conversation {
  const mapping = c.mapping ?? {};
  // current_node 是使用者最後看到的分支末端；沒有時取第一個葉節點
  let id = c.current_node ?? Object.keys(mapping).find((k) => !mapping[k].children?.length);
  const chain: ExportNode[] = [];
  const seen = new Set<string>();
  while (id && mapping[id] && !seen.has(id)) {
    seen.add(id);
    chain.push(mapping[id]);
    id = mapping[id].parent ?? undefined;
  }
  chain.reverse();
  const turns: Turn[] = [];
  for (const n of chain) {
    const role = n.message?.author?.role;
    if (role !== 'user' && role !== 'assistant') continue;
    if (n.message?.content?.content_type && !['text', 'multimodal_text'].includes(n.message.content.content_type)) continue;
    const text = nodeText(n);
    if (!text) continue;
    const last = turns[turns.length - 1];
    // 連續的助理訊息（例如分段輸出）合併為同一輪
    if (last && last.role === role) last.text += '\n\n' + text;
    else turns.push({ role, text });
  }
  return { title: c.title?.trim() || '未命名對話', turns, createdAt: c.create_time ? Math.round(c.create_time * 1000) : null };
}

export function parseExportFile(json: unknown): Conversation[] {
  const list = Array.isArray(json) ? json : [json];
  const out = list
    .filter((c): c is ExportConversation => !!c && typeof c === 'object' && 'mapping' in (c as object))
    .map(parseExportConversation)
    .filter((c) => c.turns.length > 0);
  if (!out.length) throw new Error('找不到 ChatGPT 對話。請上傳匯出資料中的 conversations.json。');
  return out;
}

const USER_MARK = /^\s*(?:#{1,4}\s*)?(you said|you|user|me|我|使用者|問)\s*[:：]?\s*$/i;
const BOT_MARK = /^\s*(?:#{1,4}\s*)?(chatgpt said|chatgpt|assistant|ai|gpt|答)\s*[:：]?\s*$/i;
const USER_INLINE = /^\s*(you said|user|me|我|使用者|問)\s*[:：]\s*(.+)$/i;
const BOT_INLINE = /^\s*(chatgpt said|chatgpt|assistant|gpt|答)\s*[:：]\s*(.+)$/i;

/**
 * 解析貼上的文字。支援：
 * - ChatGPT 網頁複製格式（「You said:」「ChatGPT said:」各自一行）
 * - 「User: …」「ChatGPT: …」、「我：…」「ChatGPT：…」
 * 沒有任何角色標記時，整段視為一則助理回答（問題留空，由使用者補上）。
 */
export function parsePastedText(text: string): Conversation {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const turns: Turn[] = [];
  let cur: Turn | null = null;
  const start = (role: Turn['role'], first = '') => {
    if (cur && cur.text.trim()) turns.push({ ...cur, text: cur.text.trim() });
    cur = { role, text: first };
  };
  for (const line of lines) {
    let m: RegExpMatchArray | null;
    if (USER_MARK.test(line)) start('user');
    else if (BOT_MARK.test(line)) start('assistant');
    else if ((m = line.match(USER_INLINE))) start('user', m[2]);
    else if ((m = line.match(BOT_INLINE))) start('assistant', m[2]);
    else if (cur) (cur as Turn).text += ((cur as Turn).text ? '\n' : '') + line;
    else start('assistant', line);
  }
  start('user');
  const merged: Turn[] = [];
  for (const t of turns) {
    const last = merged[merged.length - 1];
    if (last && last.role === t.role) last.text += '\n\n' + t.text;
    else merged.push({ ...t });
  }
  return { title: '貼上的對話', turns: merged, createdAt: null };
}

/** 依「使用者問題 → 助理回答」配對；開頭若只有回答，問題為空字串 */
export function pairTurns(c: Conversation): { question: string; answer: string }[] {
  const pairs: { question: string; answer: string }[] = [];
  let q: string | null = null;
  for (const t of c.turns) {
    if (t.role === 'user') {
      if (q !== null) pairs.push({ question: q, answer: '' });
      q = t.text;
    } else {
      pairs.push({ question: q ?? '', answer: t.text });
      q = null;
    }
  }
  if (q !== null) pairs.push({ question: q, answer: '' });
  return pairs;
}
