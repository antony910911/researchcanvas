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
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function throttled<T>(host: string, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(host) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(async () => {
    const wait = (lastCall.get(host) ?? 0) + (MIN_INTERVAL[host] ?? 0) - Date.now();
    if (wait > 0) await sleep(wait);
    lastCall.set(host, Date.now());
    return fn();
  });
  queues.set(host, run);
  return run;
}

export interface FetchOptions {
  timeoutMs?: number;
  retries?: number;
  fetchImpl?: typeof fetch;
}

export async function getText(url: string, opts: FetchOptions = {}): Promise<string> {
  const { timeoutMs = 20000, retries = 2, fetchImpl = fetch } = opts;
  const host = new URL(url).host;
  for (let attempt = 0; ; attempt++) {
    try {
      return await throttled(host, async () => {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
          const res = await fetchImpl(url, { signal: ctrl.signal });
          if (!res.ok) throw new HttpError(res.status, `${host} 回應 ${res.status}`);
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
        if (!isHttp) throw new Error(`無法連線到 ${host}（請確認網路）`);
        throw e;
      }
      await sleep(800 * 2 ** attempt);
    }
  }
}

export async function getJson<T>(url: string, opts?: FetchOptions): Promise<T> {
  return JSON.parse(await getText(url, opts)) as T;
}
