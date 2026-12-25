import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchRegisteredTask } from './dispatch.mjs';

const SECRET = 'A'.repeat(43);
const env = {
  VERCEL_ENV: 'production',
  OPERATING_PLAN_SCHEDULER_ORIGIN: 'https://scheduler.example.com',
  OPERATING_PLAN_SCHEDULER_SECRET: SECRET,
};

test('registered name dispatches one fixed authenticated path', async () => {
  let calls = 0;
  const result = await dispatchRegisteredTask('route-operating-plans', env, async (url, init) => {
    calls++;
    assert.equal(url.href, 'https://scheduler.example.com/api/reconcile');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.authorization, 'Bearer ' + SECRET);
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.body, '{}');
    assert.ok(init.signal instanceof AbortSignal);
    return new Response('{}');
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(calls, 1);
});

test('unknown job, preview, unset secret and unsafe origin never dispatch', async () => {
  const noFetch = () => assert.fail('unexpected request');
  for (const name of ['other', 'toString', '__proto__', 'https://example.com']) {
    await assert.rejects(dispatchRegisteredTask(name, env, noFetch), /UNKNOWN_REGISTERED_JOB/);
  }
  await assert.rejects(dispatchRegisteredTask('route-operating-plans', { ...env, VERCEL_ENV: 'preview' }, noFetch), /PRODUCTION_ONLY/);
  await assert.rejects(dispatchRegisteredTask('route-operating-plans', { ...env, OPERATING_PLAN_SCHEDULER_SECRET: '' }, noFetch), /NOT_CONFIGURED/);
  for (const origin of ['http://scheduler.example.com', 'https://user:pass@example.com', 'https://example.com/path', 'https://example.com/?x=y', 'https://example.com/#x', 'https://example.com:8000']) {
    await assert.rejects(dispatchRegisteredTask('route-operating-plans', { ...env, OPERATING_PLAN_SCHEDULER_ORIGIN: origin }, noFetch), /NOT_CONFIGURED/);
  }
});

test('transport timeout/rejection and non-2xx errors fail with sanitized errors; no retry storm', async () => {
  let attempts = 0;
  for (const status of [401, 403, 503, 302]) {
    await assert.rejects(dispatchRegisteredTask('route-operating-plans', env, async () => {
      attempts++;
      return new Response('secret detail', { status });
    }), /REGISTERED_JOB_FAILED/);
  }
  await assert.rejects(dispatchRegisteredTask('route-operating-plans', env, async () => {
    attempts++;
    throw new DOMException('private endpoint', 'TimeoutError');
  }), /^Error: REGISTERED_JOB_REQUEST_FAILED$/);
  assert.equal(attempts, 5);
});

test('real Schedules SDK entry parses private CloudEvent; no dispatch without metadata', async () => {
  const { POST } = await import('./api/dispatch.js');
  const originalFetch = globalThis.fetch;
  const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  let attempts = 0;
  try {
    Object.assign(process.env, env);
    globalThis.fetch = async () => { attempts++; return new Response('{}'); };
    const url = 'https://runner.example.com/api/dispatch';
    const malformed = await POST(new Request(url, { method: 'POST' }));
    assert.equal(malformed.status, 400);
    assert.equal(attempts, 0);
    const headers = {
      'ce-specversion': '1.0',
      'ce-type': 'com.vercel.schedule.v1beta',
      'ce-source': 'test-only',
      'ce-id': 'test-execution',
      'ce-vssscheduledat': '2026-12-25T14:00:00Z',
      'ce-vssscheduleid': 'test-schedule',
      'ce-vssschedulename': 'route-operating-plans',
      'ce-vssnamespace': 'default',
      'ce-vssschedulesource': 'static',
      'ce-vssexpression': '*/15 * * * *',
    };
    assert.equal((await POST(new Request(url, { method: 'POST', headers }))).status, 200);
    assert.equal(attempts, 1);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
