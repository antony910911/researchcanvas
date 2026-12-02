// 專利轉送：EPO Open Patent Services 不開放瀏覽器跨網域呼叫，所以由 Worker 代為呼叫。
// 金鑰由使用者自己提供（每次請求帶來），Worker 只把它拿去跟 EPO 換 access token，不儲存。
// 只轉送檢索、書目、請求項、說明書這幾個唯讀路徑，避免變成任意代理。

const OPS = 'https://ops.epo.org/3.2';
const PATH_OK = /^published-data\/(search\/biblio|publication\/docdb\/[A-Za-z0-9]{2}\.[A-Za-z0-9]{1,20}\.[A-Za-z0-9]{1,3}\/(claims|description|biblio))$/;

export class PatentError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

interface Body {
  key: string;
  secret: string;
  path: string;
  params: Record<string, string>;
}

export function parseBody(b: unknown): Body {
  const o = (b ?? {}) as Record<string, unknown>;
  const str = (v: unknown, max: number) => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);
  const key = str(o.key, 200);
  const secret = str(o.secret, 200);
  const path = str(o.path, 200);
  if (!key || !secret) throw new PatentError(400, '缺少 EPO 金鑰');
  if (!path || !PATH_OK.test(path)) throw new PatentError(400, '不支援的 EPO 路徑');
  const params: Record<string, string> = {};
  const p = (o.params ?? {}) as Record<string, unknown>;
  const q = str(p.q, 2000);
  if (q) params.q = q;
  const range = str(p.Range, 20);
  if (range) {
    if (!/^\d{1,4}-\d{1,4}$/.test(range)) throw new PatentError(400, 'Range 格式錯誤');
    params.Range = range;
  }
  return { key, secret, path, params };
}

const tokens = new Map<string, { token: string; exp: number }>();

async function sha(s: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function getToken(key: string, secret: string, fetchImpl: typeof fetch, fresh = false): Promise<string> {
  const id = await sha(`${key}:${secret}`);
  const hit = tokens.get(id);
  if (!fresh && hit && hit.exp > Date.now()) return hit.token;
  const res = await fetchImpl(`${OPS}/auth/accesstoken`, {
    method: 'POST',
    headers: { authorization: `Basic ${btoa(`${key}:${secret}`)}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) {
    if (res.status === 400 || res.status === 401) throw new PatentError(401, 'EPO 金鑰不正確（請檢查 Consumer Key 與 Secret）');
    throw new PatentError(502, `EPO 登入失敗（${res.status}）`);
  }
  const j = (await res.json()) as { access_token?: string; expires_in?: string | number };
  if (!j.access_token) throw new PatentError(502, 'EPO 沒有回傳 access token');
  // 提早 60 秒換新，避免剛好過期
  tokens.set(id, { token: j.access_token, exp: Date.now() + (Number(j.expires_in ?? 1200) - 60) * 1000 });
  return j.access_token;
}

/** OPS 的錯誤是 XML：<fault><code>…</code><message>…</message></fault> */
export function faultOf(text: string): { code: string; message: string } {
  const code = /<code>([^<]*)<\/code>/.exec(text)?.[1]?.trim() ?? '';
  const message = /<message>([^<]*)<\/message>/.exec(text)?.[1]?.trim() ?? '';
  return { code, message };
}

export async function proxyEpo(raw: unknown, fetchImpl: typeof fetch = fetch): Promise<{ status: number; body: string }> {
  const b = parseBody(raw);
  const url = `${OPS}/rest-services/${b.path}${Object.keys(b.params).length ? `?${new URLSearchParams(b.params)}` : ''}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await getToken(b.key, b.secret, fetchImpl, attempt > 0);
    const res = await fetchImpl(url, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
    const text = await res.text();
    if (res.ok) return { status: 200, body: text };
    const f = faultOf(text);
    // access token 過期：換新再試一次
    if ((res.status === 400 || res.status === 401) && /token/i.test(f.code + f.message) && attempt === 0) continue;
    if (res.status === 404) throw new PatentError(404, '查無結果');
    if (res.status === 403) throw new PatentError(403, /quota|robot/i.test(f.code + f.message) ? `流量額度用完或被暫時限制（${f.message || f.code}）` : `沒有權限（${f.message || f.code || 403}）`);
    if (res.status === 429) throw new PatentError(429, 'EPO 請求太頻繁，請稍後再試');
    if (res.status === 400 || res.status === 413) throw new PatentError(400, `檢索式 EPO 看不懂：${f.message || f.code || res.status}`);
    throw new PatentError(502, `EPO 回應 ${res.status}${f.message ? `：${f.message}` : ''}`);
  }
  throw new PatentError(401, 'EPO 金鑰不正確');
}
