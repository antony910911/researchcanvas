// 語意向量（Gemini embedding）：把段落轉成向量，回答問題時找「意思相近但用字不同」的段落。
// 每段只算一次（以模型 + 文字雜湊為鍵存在這台裝置的 IndexedDB，不同步），之後重複使用。
// embedding 的免費額度和回答問題分開計算；額度用完或出錯時，自動退回只用關鍵字檢索。
import { getActiveProvider } from '../ai/registry';
import { getAISettings } from '../ai/settings';
import { db } from '../db/db';
import type { Chunk } from '../domain/types';

export const EMBED_MODEL = 'gemini-embedding-001';
export const EMBED_DIM = 768;
/** 一次 API 呼叫最多幾段 */
export const EMBED_BATCH = 100;
/** 回答一題時最多新算幾段（其餘下次再補），避免一次用掉太多免費額度、也不讓回答等太久 */
export const EMBED_BUDGET = 300;
/** 太長的段落只取前面（embedding 有長度上限，前段通常已經涵蓋重點） */
const MAX_CHARS = 2000;
const BASE = 'https://generativelanguage.googleapis.com/v1beta';

export interface StoredEmbedding {
  key: string;
  vec: Float32Array;
}

export const embedKey = (c: Pick<Chunk, 'id' | 'textHash'>) => `${EMBED_MODEL}|${c.textHash || c.id}`;

/** 目前能不能用語意檢索：正在用 Gemini、有金鑰、沒有在設定裡關掉 */
export function semanticEnabled(): boolean {
  const g = getAISettings().gemini;
  return getActiveProvider().id === 'gemini' && !!g.apiKey && g.semantic !== false;
}

function normalize(v: number[]): Float32Array {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return Float32Array.from(v, (x) => x / n);
}

export const cosine = (a: Float32Array, b: Float32Array) => {
  let s = 0;
  for (let i = 0; i < a.length && i < b.length; i++) s += a[i] * b[i];
  return s;
};

export class EmbedError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** 呼叫 Gemini batchEmbedContents；回傳已正規化的向量 */
export async function embedTexts(texts: string[], task: 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY', fetchImpl: typeof fetch = fetch): Promise<Float32Array[]> {
  const { apiKey } = getAISettings().gemini;
  const out: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    const batch = texts.slice(i, i + EMBED_BATCH);
    const res = await fetchImpl(`${BASE}/models/${EMBED_MODEL}:batchEmbedContents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        requests: batch.map((t) => ({ model: `models/${EMBED_MODEL}`, content: { parts: [{ text: t.slice(0, MAX_CHARS) }] }, taskType: task, outputDimensionality: EMBED_DIM })),
      }),
    });
    if (!res.ok) {
      throw new EmbedError(res.status, res.status === 429 ? 'Gemini 語意向量的免費額度暫時用完，這次只用關鍵字檢索' : `Gemini 語意向量失敗（${res.status}），這次只用關鍵字檢索`);
    }
    const j = (await res.json()) as { embeddings?: { values?: number[] }[] };
    const embs = j.embeddings ?? [];
    if (embs.length !== batch.length) throw new EmbedError(502, 'Gemini 語意向量回傳的筆數不對，這次只用關鍵字檢索');
    for (const e of embs) out.push(normalize(e.values ?? []));
  }
  return out;
}

export interface EnsureResult {
  vectors: Map<string, Float32Array>;
  /** 這次新算了幾段 */
  added: number;
  /** 還沒有向量的段落數（超過預算，下次再補） */
  missing: number;
  error?: string;
}

/**
 * 取得段落的向量：已經算過的直接讀；沒算過的依優先順序新算，最多 budget 段。
 * priority 越前面越先算（例如摘要、關鍵字有命中的段落）。
 */
export async function ensureChunkEmbeddings(chunks: Chunk[], priority: (c: Chunk) => number, budget = EMBED_BUDGET, fetchImpl?: typeof fetch): Promise<EnsureResult> {
  const keys = chunks.map(embedKey);
  const stored = await db.embeddings.bulkGet([...new Set(keys)]);
  const have = new Map<string, Float32Array>();
  for (const s of stored) if (s) have.set(s.key, s.vec);
  const vectors = new Map<string, Float32Array>();
  const todo: Chunk[] = [];
  const queued = new Set<string>();
  chunks.forEach((c, i) => {
    const v = have.get(keys[i]);
    if (v) vectors.set(c.id, v);
    else if (!queued.has(keys[i])) {
      queued.add(keys[i]);
      todo.push(c);
    }
  });
  todo.sort((a, b) => priority(b) - priority(a));
  const now = todo.slice(0, budget);
  let error: string | undefined;
  let added = 0;
  if (now.length) {
    try {
      const vecs = await embedTexts(now.map((c) => c.text), 'RETRIEVAL_DOCUMENT', fetchImpl);
      const rows: StoredEmbedding[] = now.map((c, i) => ({ key: embedKey(c), vec: vecs[i] }));
      await db.embeddings.bulkPut(rows);
      const byKey = new Map(rows.map((r) => [r.key, r.vec]));
      chunks.forEach((c, i) => {
        const v = byKey.get(keys[i]);
        if (v && !vectors.has(c.id)) vectors.set(c.id, v);
      });
      added = now.length;
    } catch (e) {
      error = e instanceof EmbedError ? e.message : `語意向量失敗：${(e as Error).message}，這次只用關鍵字檢索`;
    }
  }
  return { vectors, added, missing: chunks.length - vectors.size, error };
}
