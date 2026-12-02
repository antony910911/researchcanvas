// 對外 HTTP：依主機限速、逾時、429/5xx 退避重試。學術 API 皆為免費服務，必須遵守其速率限制。

const lastCall = new Map<string, number>();
const queues = new Map<string, Promise<unknown>>();

/** 每個主機的最小呼叫間隔（毫秒） */
export const MIN_INTERVAL: Record<string, number> = {
  'eutils.ncbi.nlm.nih.gov': 350, // 無 API key：3 次/秒
  'www.ebi.ac.uk': 120,
};

export function setHostInterval(host: string, ms: number) {
  MIN_INTERVAL[host] = ms;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class HttpError extends Error {
  constructor(public status: number, message: string, public body = '') {
    super(message);
  }
}

/**
 * 依主機限速：只控制「送出的間隔」，不等上一個請求回來。
 * 這樣同一個主機可以同時有幾個請求在跑（例如同時下載多篇全文），又不會超過每秒次數上限。
 */
async function throttled<T>(host: string, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(host) ?? Promise.resolve();
  const slot = prev.then(async () => {
    const wait = (lastCall.get(host) ?? 0) + (MIN_INTERVAL[host] ?? 0) - Date.now();
    if (wait > 0) await sleep(wait);
    lastCall.set(host, Date.now());
  });
  queues.set(host, slot);
  await slot;
  return fn();
}

export interface FetchOptions {
  timeoutMs?: number;
  retries?: number;
  fetchImpl?: typeof fetch;
  /** 依錯誤回應決定重試前要等多久（毫秒）；回傳 null 用預設退避 */
  retryDelay?: (e: HttpError, attempt: number) => number | null;
}

export interface RequestInit2 {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
}

export async function request(url: string, init: RequestInit2 = {}, opts: FetchOptions = {}): Promise<string> {
  const { timeoutMs = 20000, retries = 2, fetchImpl = fetch, retryDelay } = opts;
  const host = new URL(url).host;
  for (let attempt = 0; ; attempt++) {
    try {
      return await throttled(host, async () => {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
          const res = await fetchImpl(url, { method: init.method ?? 'GET', headers: init.headers, body: init.body, signal: ctrl.signal });
          if (!res.ok) {
            const body = await res.text().catch(() => '');
            throw new HttpError(res.status, `${host} 回應 ${res.status}`, body);
          }
          return await res.text();
        } finally {
          clearTimeout(t);
        }
      });
    } catch (e) {
      const isHttp = e instanceof HttpError;
      const retriable = !isHttp || e.status === 429 || e.status >= 500;
      if (!retriable || attempt >= retries) {
        if ((e as Error).name === 'AbortError') throw new Error(`${host} 逾時`);
        if (!isHttp) throw new Error(`無法連線到 ${host}（請確認網路${host.includes('localhost') || host.includes('127.0.0.1') ? '，以及本機服務是否已啟動' : ''}）`);
        throw e;
      }
      const custom = isHttp && retryDelay ? retryDelay(e, attempt) : null;
      if (custom !== null && custom < 0) throw e; // 呼叫端說不用重試
      await sleep(custom ?? 800 * 2 ** attempt);
    }
  }
}

export const getText = (url: string, opts?: FetchOptions) => request(url, {}, opts);

export async function getJson<T>(url: string, opts?: FetchOptions): Promise<T> {
  return JSON.parse(await getText(url, opts)) as T;
}
