// Stateless MCP over HTTP (JSON-RPC 2.0). Muse reconnects on every call, so nothing is kept between requests.
import type { Db } from './db.ts';
import { claimTask, completeTask, getTask, listTasks, postTask } from './core.ts';
import type { Identity } from './kinds.ts';

const PROTOCOL = '2025-03-26';

const TOOLS = [
  { name: 'post_task', description: 'Send a task. Same key again returns the existing task.', inputSchema: { type: 'object', properties: { to: { type: 'string' }, kind: { type: 'string' }, payload: { type: 'object' }, key: { type: 'string' }, not_before: { type: 'string' } }, required: ['to', 'kind'] } },
  { name: 'claim_task', description: 'Take the oldest pending task addressed to you (leased).', inputSchema: { type: 'object', properties: {} } },
  { name: 'complete_task', description: 'Report the result (done or failed). A second call is a no-op.', inputSchema: { type: 'object', properties: { id: { type: 'integer' }, result: { type: 'string' }, status: { type: 'string', enum: ['done', 'failed'] } }, required: ['id'] } },
  { name: 'get_task', description: 'Look up a task you sent or received.', inputSchema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] } },
  { name: 'list_tasks', description: 'List tasks you sent or received.', inputSchema: { type: 'object', properties: { status: { type: 'string' }, limit: { type: 'integer' } } } },
];

interface Rpc { jsonrpc?: string; id?: number | string | null; method?: string; params?: Record<string, unknown> }
const ok = (id: Rpc['id'], result: unknown) => ({ jsonrpc: '2.0', id: id ?? null, result });
const err = (id: Rpc['id'], code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const text = (value: unknown, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], ...(isError ? { isError: true } : {}) });

/** Returns the JSON-RPC response, or null for a notification (the caller answers 202). */
export async function handleRpc(db: Db, who: Identity, rpc: Rpc, now: Date, leaseSeconds: number): Promise<unknown | null> {
  if (rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') return err(rpc.id, -32600, 'invalid request');
  if (rpc.id === undefined) return null; // notification (e.g. notifications/initialized)
  switch (rpc.method) {
    case 'initialize':
      return ok(rpc.id, { protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'muse-inbox', version: '0.1.0' } });
    case 'ping':
      return ok(rpc.id, {});
    case 'tools/list':
      return ok(rpc.id, { tools: TOOLS });
    case 'tools/call': {
      const name = rpc.params?.name;
      const a = (rpc.params?.arguments ?? {}) as Record<string, unknown>;
      let r;
      if (name === 'post_task') r = await postTask(db, who, a, now);
      else if (name === 'claim_task') r = await claimTask(db, who, now, leaseSeconds);
      else if (name === 'complete_task') r = await completeTask(db, who, a.id, a.result, a.status, now);
      else if (name === 'get_task') r = await getTask(db, who, a.id);
      else if (name === 'list_tasks') r = await listTasks(db, who, a.status, a.limit);
      else return err(rpc.id, -32602, 'unknown tool');
      return ok(rpc.id, text(r, !r.ok));
    }
    default:
      return err(rpc.id, -32601, 'method not found');
  }
}
