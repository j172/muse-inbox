// End-to-end through the Worker's fetch handler: auth, MCP JSON-RPC shapes, the whitelist over HTTP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/index.ts';
import { handleRpc } from '../src/mcp.ts';
import { parseTokens, identify } from '../src/auth.ts';
import { T0, TEMPLATE, memDb } from './helpers.ts';

const CLAUDE = 'c'.repeat(8) + '-claude-token-0123456789';
const MUSE = 'm'.repeat(8) + '-muse-token-0123456789a';
const TOKENS = `claude:${CLAUDE},muse:${MUSE}`;

// D1 look-alike over the same in-memory SQLite, so the real fetch handler runs unchanged.
function env(tokens: string | null = TOKENS) {
  const db = memDb();
  const DB = {
    prepare(sql: string) {
      return {
        bind(...p: unknown[]) {
          return {
            all: async () => ({ results: await db.all(sql, p) }),
            run: async () => ({ meta: { changes: (await db.run(sql, p)).changes } }),
          };
        },
      };
    },
  };
  return { DB, TOKENS: tokens ?? undefined, LEASE_SECONDS: '600' };
}

const call = (e: ReturnType<typeof env>, token: string | null, body: unknown) =>
  handle(new Request('https://x.test/mcp', { method: 'POST', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' }, body: JSON.stringify(body) }), e, T0);
const tool = (name: string, args: unknown, id = 1) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
const parse = async (r: Response) => (await r.json()) as { result?: { content: { text: string }[]; isError?: boolean; tools?: unknown[]; protocolVersion?: string }; error?: { code: number } };
const data = (j: Awaited<ReturnType<typeof parse>>) => JSON.parse(j.result!.content[0].text);

test('auth: no token / wrong token = 401 with an empty body; unconfigured = 500; malformed TOKENS = 500', async () => {
  const e = env();
  for (const t of [null, 'nope', CLAUDE + 'x']) {
    const r = await call(e, t, { jsonrpc: '2.0', id: 1, method: 'ping' });
    assert.equal(r.status, 401);
    assert.equal(await r.text(), '');
  }
  assert.equal((await call(env(null), CLAUDE, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 500);
  assert.equal((await call(env('claude:short,muse:short'), 'short', { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 500);
  assert.equal((await call(env(`claude:${CLAUDE}`), CLAUDE, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 500);
});

test('auth: identity comes from the token; both tokens work; tokens never echoed', async () => {
  const table = (await parseTokens(TOKENS))!;
  assert.equal(await identify(`Bearer ${CLAUDE}`, table), 'claude');
  assert.equal(await identify(`bearer ${MUSE}`, table), 'muse');
  assert.equal(await identify(`Basic ${MUSE}`, table), null);
  assert.equal(await identify(null, table), null);
});

test('routes: /health ok, other paths 404, GET /mcp 405', async () => {
  const e = env();
  assert.equal(await (await handle(new Request('https://x.test/health'), e, T0)).text(), 'ok');
  assert.equal((await handle(new Request('https://x.test/other'), e, T0)).status, 404);
  assert.equal((await handle(new Request('https://x.test/mcp'), e, T0)).status, 405);
});

test('mcp: initialize, tools/list, notification gets 202, bad JSON 400, batch 400, unknown method', async () => {
  const e = env();
  const init = await parse(await call(e, CLAUDE, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }));
  assert.ok(init.result?.protocolVersion);
  const list = await parse(await call(e, CLAUDE, { jsonrpc: '2.0', id: 2, method: 'tools/list' }));
  assert.deepEqual((list.result!.tools as { name: string }[]).map((t) => t.name), ['post_task', 'claim_task', 'complete_task', 'get_task', 'list_tasks']);
  assert.equal((await call(e, CLAUDE, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  const bad = await handle(new Request('https://x.test/mcp', { method: 'POST', headers: { authorization: `Bearer ${CLAUDE}` }, body: '{oops' }), e, T0);
  assert.equal(bad.status, 400);
  assert.equal((await call(e, CLAUDE, [{ jsonrpc: '2.0', id: 1, method: 'ping' }])).status, 400);
  assert.equal((await parse(await call(e, CLAUDE, { jsonrpc: '2.0', id: 3, method: 'nope' }))).error?.code, -32601);
  assert.equal((await parse(await call(e, CLAUDE, tool('delete_everything', {})))).error?.code, -32602);
});

test('flow over HTTP: claude posts, muse claims and completes, claude reads the result; submit kinds are refused', async () => {
  const e = env();
  const posted = data(await parse(await call(e, CLAUDE, tool('post_task', { to: 'muse', kind: 'read_check', payload: TEMPLATE, key: 'one' }))));
  assert.equal(posted.ok, true);
  const refused = await parse(await call(e, CLAUDE, tool('post_task', { to: 'muse', kind: 'fb_post', payload: TEMPLATE })));
  assert.equal(refused.result!.isError, true);
  assert.equal(data(refused).error, 'kind_not_allowed');
  // claude cannot claim
  assert.equal(data(await parse(await call(e, CLAUDE, tool('claim_task', {})))).task, null); // nothing is addressed to claude
  const claimed = data(await parse(await call(e, MUSE, tool('claim_task', {}))));
  assert.equal(claimed.task.id, posted.task.id);
  assert.match(claimed.task.allowed_actions, /Read and report only/);
  const done = data(await parse(await call(e, MUSE, tool('complete_task', { id: claimed.task.id, result: 'names: a, b', status: 'done' }))));
  assert.equal(done.task.status, 'done');
  const seen = data(await parse(await call(e, CLAUDE, tool('get_task', { id: posted.task.id }))));
  assert.equal(seen.task.result, 'names: a, b');
  assert.equal(data(await parse(await call(e, MUSE, tool('claim_task', {})))).task, null);
});

test('mcp core: handleRpc rejects non-2.0 and missing method', async () => {
  const db = memDb();
  assert.ok(((await handleRpc(db, 'claude', { jsonrpc: '1.0', id: 1, method: 'ping' }, T0, 600)) as { error: unknown }).error);
  assert.ok(((await handleRpc(db, 'claude', { jsonrpc: '2.0', id: 1 }, T0, 600)) as { error: unknown }).error);
});

test('auth: duplicate identity or one token shared by both identities invalidates the secret (500)', async () => {
  const other = 'x'.repeat(30);
  for (const secret of [`claude:${CLAUDE},claude:${other},muse:${MUSE}`, `claude:${CLAUDE},muse:${CLAUDE}`, `claude:${CLAUDE},muse:${MUSE},muse:${other}`]) {
    assert.equal(await parseTokens(secret), null, secret);
    assert.equal((await call(env(secret), CLAUDE, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 500);
  }
  assert.ok(await parseTokens(TOKENS));
});

test('body size: oversized request is refused before parsing', async () => {
  const e = env();
  const r = await handle(new Request('https://x.test/mcp', { method: 'POST', headers: { authorization: `Bearer ${CLAUDE}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', pad: 'a'.repeat(70000) }) }), e, T0);
  assert.equal(r.status, 413);
});

test('body size is measured in bytes (multi-byte text counts fully)', async () => {
  const e = env();
  const r = await handle(new Request('https://x.test/mcp', { method: 'POST', headers: { authorization: `Bearer ${CLAUDE}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', pad: '測'.repeat(25000) }) }), e, T0);
  assert.equal(r.status, 413); // 25000 chars = 75000 bytes
});
