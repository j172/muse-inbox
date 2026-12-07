import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimTask, completeTask, getTask, listTasks, looksLikeSecret, postTask, purgeOld, MAX_ATTEMPTS, MAX_PENDING_PER_SENDER } from '../src/core.ts';
import { BLOCKED_KINDS } from '../src/kinds.ts';
import { T0, TEMPLATE, later, memDb } from './helpers.ts';

const post = (db: ReturnType<typeof memDb>, kind: string, extra: Record<string, unknown> = {}, who: 'claude' | 'muse' = 'claude') =>
  postTask(db, who, { to: who === 'claude' ? 'muse' : 'claude', kind, ...extra }, T0);

test('whitelist: the claude token can post ping, read_check, fill_stop', async () => {
  const db = memDb();
  assert.equal((await post(db, 'ping')).ok, true);
  assert.equal((await post(db, 'read_check', { payload: TEMPLATE })).ok, true);
  assert.equal((await post(db, 'fill_stop', { payload: TEMPLATE })).ok, true);
});

test('whitelist: every submit-type kind and any unknown kind is rejected and nothing is stored', async () => {
  const db = memDb();
  for (const k of [...BLOCKED_KINDS, 'browse', 'unknown', 'PING', 'ping ', '__proto__', 'constructor', 'toString']) {
    const r = await post(db, k, { payload: TEMPLATE });
    assert.equal(r.ok, false, k);
    assert.equal(!r.ok && r.error, 'kind_not_allowed', k);
  }
  assert.equal((await db.all('SELECT * FROM tasks')).length, 0);
});

test('whitelist: a non-string kind is rejected', async () => {
  for (const k of [undefined, null, 5, {}, ['ping']]) {
    const r = await postTask(memDb(), 'claude', { to: 'muse', kind: k }, T0);
    assert.equal(!r.ok && r.error, 'kind_not_allowed');
  }
});

test('permissions: recipients are fixed; muse posts only note/report to claude; muse cannot queue work for itself', async () => {
  const db = memDb();
  assert.equal((await postTask(db, 'claude', { to: 'claude', kind: 'ping' }, T0)).ok, false);
  assert.equal((await postTask(db, 'muse', { to: 'muse', kind: 'note' }, T0)).ok, false);
  assert.equal((await postTask(db, 'muse', { to: 'claude', kind: 'fill_stop', payload: TEMPLATE }, T0)).ok, false);
  assert.equal((await postTask(db, 'muse', { to: 'claude', kind: 'note', payload: { text: 'hello' } }, T0)).ok, true);
});

test('permissions: each identity gets only its own mail; only the addressee can complete or read', async () => {
  const db = memDb();
  const t = await post(db, 'ping');
  assert.equal((await claimTask(db, 'claude', T0, 600) as { task: unknown }).task, null); // nothing is addressed to claude
  const c = await claimTask(db, 'muse', T0, 600);
  assert.equal(c.ok && c.task?.id, t.ok && t.task.id);
  assert.equal(!(await completeTask(db, 'claude', c.ok && c.task ? c.task.id : 0, 'x', 'done', T0)).ok, true);
  assert.equal((await getTask(db, 'claude', 1)).ok, true);
  // a note from muse to claude is not visible to... muse is the sender so it is; an unrelated id is not
  assert.equal((await getTask(db, 'muse', 999)).ok, false);
});

test('payload: required fields, forced max_attempts, size cap, object only', async () => {
  const db = memDb();
  assert.equal((await post(db, 'read_check', { payload: { goal: 'x' } })).ok, false);
  const f = await post(db, 'fill_stop', { payload: { ...TEMPLATE, max_attempts: 5 } });
  assert.equal(f.ok && (f.task.payload as { max_attempts: number }).max_attempts, 1);
  assert.equal((await post(db, 'ping', { payload: 'string' })).ok, false);
  assert.equal((await post(db, 'ping', { payload: ['a'] })).ok, false);
  const big = await post(db, 'ping', { payload: { text: 'a b '.repeat(6000) } });
  assert.equal(!big.ok && big.error, 'payload_too_large');
});

test('secrets: credential-looking payloads and results are refused', async () => {
  assert.equal(looksLikeSecret('Authorization: Bearer abcdefgh12345'), true);
  assert.equal(looksLikeSecret('password=hunter2'), true);
  assert.equal(looksLikeSecret('0123456789abcdef0123456789abcdef0123'), true);
  assert.equal(looksLikeSecret('normal sentence about the page title'), false);
  const db = memDb();
  const r = await post(db, 'read_check', { payload: { ...TEMPLATE, context: 'use password: hunter2' } });
  assert.equal(!r.ok && r.error, 'no_secrets_in_tasks');
  await post(db, 'ping');
  const c = await claimTask(db, 'muse', T0, 600);
  const done = await completeTask(db, 'muse', c.ok && c.task ? c.task.id : 0, 'token=abcdef123456', 'done', T0);
  assert.equal(!done.ok && done.error, 'no_secrets_in_tasks');
});

test('dedupe: the same key from the same sender returns the existing task', async () => {
  const db = memDb();
  const a = await post(db, 'ping', { key: 'k1' });
  const b = await post(db, 'read_check', { key: 'k1', payload: TEMPLATE });
  assert.equal(a.ok && !a.deduped, true);
  assert.equal(b.ok && b.deduped, true);
  assert.equal(b.ok && a.ok && b.task.id, a.ok && a.task.id);
  assert.equal((await db.all('SELECT * FROM tasks')).length, 1);
  const c = await post(db, 'ping', { key: 'k2' });
  assert.equal(c.ok && c.deduped, false);
  assert.equal((await post(db, 'ping', { key: 'bad key!' })).ok, false);
});

test('not_before hides a task until its time; offsets are normalised to UTC', async () => {
  const db = memDb();
  await post(db, 'ping', { not_before: '2026-12-08T19:00:00+08:00' }); // = 11:00Z
  assert.equal((await claimTask(db, 'muse', T0, 600) as { task: unknown }).task, null);
  const c = await claimTask(db, 'muse', later(3600), 600);
  assert.equal(c.ok && c.task !== null, true);
  assert.equal((await post(db, 'ping', { not_before: '2026-12-08 19:00' })).ok, false);
  assert.equal((await post(db, 'ping', { not_before: '2026-12-08T19:00:00' })).ok, false);
});

test('claim: oldest first, leased, nothing handed out twice while the lease is live; idle returns null', async () => {
  const db = memDb();
  await post(db, 'ping', { key: 'a' });
  await post(db, 'ping', { key: 'b' });
  const c1 = await claimTask(db, 'muse', T0, 600);
  const c2 = await claimTask(db, 'muse', later(5), 600);
  const c3 = await claimTask(db, 'muse', later(6), 600);
  assert.equal(c1.ok && c1.task?.key, 'a');
  assert.equal(c2.ok && c2.task?.key, 'b');
  assert.equal(c3.ok && c3.task, null);
  assert.equal(c1.ok && c1.task?.allowed_actions.length! > 0, true);
});

test('lease: an expired lease is handed out again; after 3 expired leases the task fails', async () => {
  const db = memDb();
  await post(db, 'ping');
  let t = 0;
  for (let i = 1; i <= MAX_ATTEMPTS; i++) {
    const c = await claimTask(db, 'muse', later(t), 600);
    assert.equal(c.ok && c.task?.attempts, i);
    t += 601;
  }
  const last = await claimTask(db, 'muse', later(t), 600);
  assert.equal(last.ok && last.task, null);
  const row = (await db.all<{ status: string; result: string }>('SELECT status, result FROM tasks'))[0];
  assert.equal(row.status, 'failed');
  assert.match(row.result, /lease expired 3 times/);
});

test('complete: idempotent, done/failed only, needs a claim, result truncated', async () => {
  const db = memDb();
  const p = await post(db, 'ping');
  const id = p.ok ? p.task.id : 0;
  assert.equal((await completeTask(db, 'muse', id, 'x', 'done', T0)).ok, false); // not claimed yet
  await claimTask(db, 'muse', T0, 600);
  assert.equal((await completeTask(db, 'muse', id, 'x', 'bogus', T0)).ok, false);
  const first = await completeTask(db, 'muse', id, 'pong', 'done', later(10));
  assert.equal(first.ok && !first.noop && first.task.status, 'done');
  const second = await completeTask(db, 'muse', id, 'other', 'failed', later(20));
  assert.equal(second.ok && second.noop, true);
  assert.equal(second.ok && second.task.result, 'pong');
  assert.equal((await completeTask(db, 'muse', 'x', 'r', 'done', T0)).ok, false);
});

test('complete: a lease that expired but was never re-issued can still be completed', async () => {
  const db = memDb();
  const p = await post(db, 'ping');
  await claimTask(db, 'muse', T0, 600);
  const r = await completeTask(db, 'muse', p.ok ? p.task.id : 0, 'late but fine', 'done', later(9999));
  assert.equal(r.ok && r.task.status, 'done');
});

test('pending cap per sender', async () => {
  const db = memDb();
  for (let i = 0; i < MAX_PENDING_PER_SENDER; i++) assert.equal((await post(db, 'ping')).ok, true);
  const r = await post(db, 'ping');
  assert.equal(!r.ok && r.error, 'too_many_pending');
});

test('list/get: only own tasks, status filter, limit capped', async () => {
  const db = memDb();
  await post(db, 'ping');
  await postTask(db, 'muse', { to: 'claude', kind: 'note', payload: { text: 'hi' } }, T0);
  const mine = await listTasks(db, 'claude', undefined, undefined);
  assert.equal(mine.ok && mine.tasks.length, 2);
  assert.equal((await listTasks(db, 'claude', 'done', undefined)).ok && 0, 0);
  assert.equal((await listTasks(db, 'claude', 'bogus', undefined)).ok, false);
  assert.equal((await listTasks(db, 'claude', undefined, 0)).ok, false);
});

test('purge: only finished tasks older than 30 days are deleted', async () => {
  const db = memDb();
  await post(db, 'ping', { key: 'old' });
  await claimTask(db, 'muse', T0, 600);
  await completeTask(db, 'muse', 1, 'ok', 'done', T0);
  await post(db, 'ping', { key: 'open' });
  assert.equal(await purgeOld(db, later(29 * 86400)), 0);
  assert.equal(await purgeOld(db, later(31 * 86400)), 1);
  assert.equal((await db.all('SELECT * FROM tasks')).length, 1);
});

test('fill_stop is one attempt on the server: an expired lease fails it, it is never re-issued (other kinds are)', async () => {
  const db = memDb();
  await post(db, 'fill_stop', { payload: TEMPLATE });
  await post(db, 'read_check', { payload: TEMPLATE });
  const c1 = await claimTask(db, 'muse', T0, 600);
  assert.equal(c1.ok && c1.task?.kind, 'fill_stop');
  const c2 = await claimTask(db, 'muse', later(601), 600);
  assert.equal(c2.ok && c2.task?.kind, 'read_check'); // fill_stop skipped
  const rows = await db.all<{ kind: string; status: string; result: string | null }>('SELECT kind, status, result FROM tasks ORDER BY id');
  assert.equal(rows[0].status, 'failed');
  assert.match(rows[0].result ?? '', /never re-issued/);
  await post(db, 'ping');
  const c3 = await claimTask(db, 'muse', later(5000), 600); // read_check lease also expired -> re-issued (attempt 2)
  assert.equal(c3.ok && c3.task?.kind, 'read_check');
  assert.equal(c3.ok && c3.task?.attempts, 2);
});

test('cap cannot stall: claude acknowledges muse notes; unclaimed notes expire after 7 days; far-future not_before is refused', async () => {
  const db = memDb();
  for (let i = 0; i < MAX_PENDING_PER_SENDER; i++) assert.equal((await post(db, 'note', { payload: { text: 'n' } }, 'muse')).ok, true);
  assert.equal((await post(db, 'note', { payload: { text: 'n' } }, 'muse')).ok, false); // full
  const c = await claimTask(db, 'claude', T0, 600); // claude can claim the notes addressed to it
  assert.equal(c.ok && c.task?.kind, 'note');
  assert.match(c.ok && c.task ? c.task.allowed_actions : '', /acknowledge/);
  assert.equal((await completeTask(db, 'claude', c.ok && c.task ? c.task.id : 0, 'seen', 'done', T0)).ok, true);
  assert.equal((await post(db, 'note', { payload: { text: 'n' } }, 'muse')).ok, true); // one slot freed
  // the rest expire unclaimed after 7 days, so muse is never locked out
  const r = await postTask(db, 'muse', { to: 'claude', kind: 'note', payload: { text: 'later' } }, later(8 * 86400));
  assert.equal(r.ok, true);
  const open = await db.all<{ n: number }>("SELECT COUNT(*) AS n FROM tasks WHERE status IN ('pending','claimed')");
  assert.equal(open[0].n, 1);
  // not_before is limited to 30 days ahead, so a far-future task cannot occupy a slot forever
  assert.equal((await post(db, 'ping', { not_before: '2027-12-08T10:00:00+08:00' })).ok, false);
  assert.equal((await post(db, 'ping', { not_before: '2026-12-30T10:00:00+08:00' })).ok, true);
});

test('stale unclaimed tasks (any kind) expire after 30 days and stop counting', async () => {
  const db = memDb();
  await post(db, 'ping', { not_before: '2026-12-30T00:00:00Z' });
  await postTask(db, 'claude', { to: 'muse', kind: 'ping' }, later(31 * 86400));
  const rows = await db.all<{ status: string }>('SELECT status FROM tasks ORDER BY id');
  assert.equal(rows[0].status, 'failed');
  assert.equal(rows[1].status, 'pending');
});

test('cron expiry also closes claimed tasks whose lease ran out a day ago and were never re-claimed', async () => {
  const db = memDb();
  await post(db, 'ping');
  await claimTask(db, 'muse', T0, 600);
  assert.equal(await purgeOld(db, later(3600)), 0); // lease only just expired: left for the next claim
  await purgeOld(db, later(2 * 86400));
  const row = (await db.all<{ status: string; result: string }>('SELECT status, result FROM tasks'))[0];
  assert.equal(row.status, 'failed');
  assert.equal(row.result, 'lease expired');
});
