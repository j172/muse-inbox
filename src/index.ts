import { d1Db } from './db.ts';
import { identify, parseTokens, type TokenTable } from './auth.ts';
import { handleRpc } from './mcp.ts';
import { purgeOld } from './core.ts';

interface Env {
  DB: Parameters<typeof d1Db>[0];
  TOKENS?: string;
  LEASE_SECONDS?: string;
}

const MAX_BODY_BYTES = 64 * 1024;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let cache: { secret: string | undefined; table: TokenTable | null } | null = null;
async function tokens(env: Env): Promise<TokenTable | null> {
  if (!cache || cache.secret !== env.TOKENS) cache = { secret: env.TOKENS, table: await parseTokens(env.TOKENS) };
  return cache.table;
}

export async function handle(request: Request, env: Env, now = new Date()): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === '/health' && request.method === 'GET') return new Response('ok');
  if (url.pathname !== '/mcp') return new Response('not found', { status: 404 });
  if (request.method !== 'POST') return new Response('method not allowed', { status: 405, headers: { allow: 'POST' } });

  const table = await tokens(env);
  if (!table) return new Response('server not configured', { status: 500 });
  const who = await identify(request.headers.get('authorization'), table);
  if (!who) return new Response(null, { status: 401 });

  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > MAX_BODY_BYTES) return new Response('payload too large', { status: 413 });
  const buf = await request.arrayBuffer(); // measured in bytes, also for chunked bodies without a content-length
  if (buf.byteLength > MAX_BODY_BYTES) return new Response('payload too large', { status: 413 });
  const raw = new TextDecoder().decode(buf);
  let rpc: unknown;
  try { rpc = JSON.parse(raw); } catch { return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }, 400); }
  if (Array.isArray(rpc) || typeof rpc !== 'object' || rpc === null) return json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'single JSON-RPC object expected' } }, 400);

  const lease = Number(env.LEASE_SECONDS) > 0 ? Number(env.LEASE_SECONDS) : 600;
  const out = await handleRpc(d1Db(env.DB), who, rpc as Record<string, unknown>, now, lease);
  return out === null ? new Response(null, { status: 202 }) : json(out);
}

export default {
  fetch: (request: Request, env: Env) => handle(request, env),
  async scheduled(_event: unknown, env: Env) {
    await purgeOld(d1Db(env.DB), new Date());
  },
};
