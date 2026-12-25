import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeDispatch, createReconcileHandler, reconcileDuePlans, databaseConfig } from './reconcile.mjs';

const SECRET = 'B'.repeat(43);
const env = {
  VERCEL_ENV: 'production', OPERATING_PLAN_SCHEDULER_SECRET: SECRET,
  JOBS_DATABASE_URL: 'postgresql://valryde_operating_plan_scheduler:fake-password@neon.example.com/valrydedb?sslmode=require',
};
const request = (authorization = 'Bearer ' + SECRET, method = 'POST') =>
  new Request('https://scheduler.example.com/api/reconcile', { method, headers: { authorization } });
const logger = () => ({ info: () => {}, error: () => {} });
function fixture(outcomes) {
  let queries = 0, connected = 0, ended = 0;
  return {
    client: {
      async connect() { connected++; },
      async query(sql) {
        queries++;
        assert.equal(sql, 'SELECT status FROM dbo.reconcile_due_route_plans()');
        const value = outcomes.shift();
        if (value instanceof Error) throw value;
        return { rows: value ? [{ status: value }] : [] };
      },
      async end() { ended++; },
    },
    counts: () => ({ queries, connected, ended }),
  };
}

test('only exact server credential in production permits invocation', async () => {
  assert.equal(authorizeDispatch(request(), env), true);
  for (const auth of ['', 'Bearer wrong', 'Bearer ' + 'A'.repeat(43), 'Bearer ' + 'é'.repeat(43)]) {
    assert.equal(authorizeDispatch(request(auth), env), false);
  }
  for (const disabled of [{ ...env, VERCEL_ENV: 'preview' }, { ...env, OPERATING_PLAN_SCHEDULER_SECRET: '' }]) {
    assert.equal(authorizeDispatch(request(), disabled), false);
  }
  const handler = createReconcileHandler({ env, createClient: () => assert.fail('unauthorized connection'), log: logger() });
  assert.equal((await handler(request('Bearer wrong'))).status, 403);
  assert.equal((await handler(request(undefined, 'GET'))).status, 405);
});

test('database config refuses owner, alternate database, ssl bypass, and connection option injection', () => {
  const config = databaseConfig(env);
  assert.equal(config.ssl.rejectUnauthorized, true);
  assert.equal(config.statement_timeout, 7000);
  assert.equal(config.lock_timeout, 3000);
  assert.ok(!config.connectionString.includes('sslmode'));
  for (const value of [
    env.JOBS_DATABASE_URL.replace('valryde_operating_plan_scheduler', 'neondb_owner'),
    env.JOBS_DATABASE_URL.replace('/valrydedb', '/other'),
    env.JOBS_DATABASE_URL.replace('require', 'disable'),
    env.JOBS_DATABASE_URL + '&options=-c%20search_path%3Dpublic',
  ]) assert.throws(() => databaseConfig({ ...env, JOBS_DATABASE_URL: value }), /NOT_CONFIGURED/);
});

test('actual outcome accounting, independent calls, drain empty and retry idempotent result', async () => {
  const f = fixture(['APPLIED', 'BLOCKED', 'SKIPPED']);
  const handler = createReconcileHandler({ env, createClient: () => f.client, log: logger() });
  const first = await handler(request());
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { applied: 1, blocked: 1, skipped: 1, drained: true });
  assert.deepEqual(await (await handler(request())).json(), { applied: 0, blocked: 0, skipped: 0, drained: true });
  assert.deepEqual(f.counts(), { queries: 5, connected: 2, ended: 2 });
});

test('caps query count and time; unknown or unexpected results fail', async () => {
  const f = fixture(Array(100).fill('APPLIED'));
  assert.deepEqual(await reconcileDuePlans(f.client), { applied: 10, blocked: 0, skipped: 0, drained: false });
  assert.equal(f.counts().queries, 10);
  let time = 0;
  assert.deepEqual(await reconcileDuePlans(f.client, () => (time += 8000)), { applied: 1, blocked: 0, skipped: 0, drained: false });
  await assert.rejects(reconcileDuePlans(fixture(['UNEXPECTED']).client), /INVALID_RECONCILIATION_RESULT/);
});

test('database timeout fails closed, releases connection, and redacts error details', async () => {
  const f = fixture([new Error('password or SQL detail should not escape')]);
  const logs = [];
  const handler = createReconcileHandler({ env, createClient: () => f.client, log: { info: () => {}, error: (...parts) => logs.push(parts) } });
  const response = await handler(request());
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'RECONCILIATION_UNAVAILABLE' });
  assert.deepEqual(logs, [['route_plan_reconciliation_failed']]);
  assert.deepEqual(f.counts(), { queries: 1, connected: 1, ended: 1 });
});

test('deployed entrypoint rejects an unconfigured direct call before database access', async () => {
  const { GET, POST } = await import('./api/reconcile.js');
  assert.equal((await GET(request(undefined, 'GET'))).status, 405);
  assert.equal((await POST(request('Bearer invalid'))).status, 403);
});
