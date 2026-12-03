// Cloudflare Worker：/api/* 為同步 API，其餘交給靜態檔（App 本體）
import type { D1Database, Fetcher } from './d1';
import { PatentError, proxyEpo } from './patents';
import { authenticate, claim, pull, push, status, SyncError, syncSetupState } from './sync';

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** 祕密變數：同步金鑰，格式「名稱:金鑰」逗號分隔 */
  SYNC_TOKENS?: string;
  /** 允許跨網域呼叫 API 的網址（例如本機開發），逗號分隔 */
  ALLOWED_ORIGINS?: string;
}

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('origin');
  if (!origin || origin === new URL(request.url).origin) return {};
  const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!allowed.includes(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
}

export async function handleApi(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const cors = corsHeaders(request, env);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  try {
    if (url.pathname === '/api/health') {
      const st = await syncSetupState(env.DB, env.SYNC_TOKENS);
      return json({ ok: true, syncConfigured: st.configured, claimable: st.claimable }, 200, cors);
    }
    if (url.pathname === '/api/patents/epo' && request.method === 'POST') {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        throw new PatentError(400, '不是 JSON');
      }
      const r = await proxyEpo(body);
      return new Response(r.body, { status: r.status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...cors } });
    }
    if (url.pathname === '/api/sync/claim' && request.method === 'POST') return json(await claim(env.DB, request.headers.get('authorization'), env.SYNC_TOKENS), 200, cors);
    const user = await authenticate(request.headers.get('authorization'), env.SYNC_TOKENS, env.DB);
    if (url.pathname === '/api/sync/status' && request.method === 'GET') return json(await status(env.DB, user), 200, cors);
    if (url.pathname === '/api/sync/pull' && request.method === 'GET') {
      const since = Number(url.searchParams.get('since') ?? 0) || 0;
      const limit = Number(url.searchParams.get('limit') ?? 0) || undefined;
      return new Response(await pull(env.DB, user, since, limit), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...cors } });
    }
    if (url.pathname === '/api/sync/push' && request.method === 'POST') {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        throw new SyncError(400, '不是 JSON');
      }
      return json(await push(env.DB, user, body), 200, cors);
    }
    return json({ error: '找不到此 API' }, 404, cors);
  } catch (e) {
    if (e instanceof SyncError || e instanceof PatentError) return json({ error: e.message }, e.status, cors);
    console.error(e);
    return json({ error: '伺服器錯誤' }, 500, cors);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return handleApi(request, env);
    return env.ASSETS.fetch(request);
  },
};
