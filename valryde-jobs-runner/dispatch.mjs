// Only these source-defined names can reach a service. Never use a schedule
// payload, user-supplied URL, or callback URL as a destination.
const TASKS = Object.freeze({
  'route-operating-plans': Object.freeze({
    origin: 'OPERATING_PLAN_SCHEDULER_ORIGIN',
    credential: 'OPERATING_PLAN_SCHEDULER_SECRET',
    path: '/api/reconcile',
  }),
});
export async function dispatchRegisteredTask(name, env = process.env, fetcher = fetch) {
  const task = Object.hasOwn(TASKS, name) ? TASKS[name] : null;
  if (!task) throw new Error('UNKNOWN_REGISTERED_JOB');
  if (env.VERCEL_ENV !== 'production') throw new Error('JOBS_PRODUCTION_ONLY');
  const secret = env[task.credential];
  if (!secret || !/^[A-Za-z0-9_-]{43,128}$/.test(secret)) throw new Error('JOB_NOT_CONFIGURED');
  let origin;
  try {
    origin = new URL(env[task.origin]);
    if (origin.protocol !== 'https:' || origin.username || origin.password ||
      origin.pathname !== '/' || origin.search || origin.hash || origin.port) throw new Error();
  } catch {
    throw new Error('JOB_NOT_CONFIGURED');
  }
  let result;
  try {
    result = await fetcher(new URL(task.path, origin), {
      method: 'POST',
      headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
      body: '{}',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(25_000),
    });
  } catch {
    throw new Error('REGISTERED_JOB_REQUEST_FAILED');
  }
  if (!result.ok) throw new Error('REGISTERED_JOB_FAILED');
  // No remote error body, URL, credentials, or business records in logs.
  return { ok: true };
}
