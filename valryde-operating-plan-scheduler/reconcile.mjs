import { timingSafeEqual } from 'node:crypto';

export function authorizeDispatch(request, env) {
  if (env.VERCEL_ENV !== 'production') return false;
  const secret = env.OPERATING_PLAN_SCHEDULER_SECRET;
  if (!secret || !/^[A-Za-z0-9_-]{43,128}$/.test(secret)) return false;
  const actual = Buffer.from(request.headers.get('authorization') ?? '');
  const expected = Buffer.from('Bearer ' + secret);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const STATUS_FIELDS = Object.freeze({ APPLIED: 'applied', BLOCKED: 'blocked', SKIPPED: 'skipped' });
export async function reconcileDuePlans(client, clock = Date.now) {
  const result = { applied: 0, blocked: 0, skipped: 0, drained: false };
  const started = clock();
  // Each SELECT commits independently. The SQL function owns transactions,
  // authorization, schedule checks, and concurrent projection locking.
  for (let count = 0; count < 10 && clock() - started < 12_000; count += 1) {
    const { rows } = await client.query('SELECT status FROM dbo.reconcile_due_route_plans()');
    if (rows.length === 0) {
      result.drained = true;
      break;
    }
    if (rows.length !== 1 || !Object.hasOwn(STATUS_FIELDS, rows[0].status))
      throw new Error('INVALID_RECONCILIATION_RESULT');
    result[STATUS_FIELDS[rows[0].status]] += 1;
  }
  return result;
}

export function databaseConfig(env) {
  // Production-only, dedicated LOGIN role generated outside source control.
  // Require normal CA / hostname checks; do not inherit caller SSL overrides.
  let uri;
  try {
    uri = new URL(env.JOBS_DATABASE_URL);
    if (!['postgresql:', 'postgres:'].includes(uri.protocol) || uri.username !== 'valryde_operating_plan_scheduler' ||
      !uri.password || !uri.hostname || uri.pathname !== '/valrydedb' || uri.hash ||
      [...uri.searchParams.keys()].some(key => !['sslmode','channel_binding'].includes(key)) ||
      !['require','verify-full'].includes(uri.searchParams.get('sslmode'))) throw new Error();
  } catch {
    throw new Error('JOBS_DATABASE_NOT_CONFIGURED');
  }
  // Connection-string SSL parameters can override the explicit SSL object.
  uri.searchParams.delete('sslmode');
  return {
    connectionString: uri.toString(),
    ssl: { rejectUnauthorized: true },
    application_name: 'valryde-operating-plan-scheduler',
    connectionTimeoutMillis: 5_000,
    statement_timeout: 7_000,
    lock_timeout: 3_000,
    query_timeout: 8_000,
  };
}

export function createReconcileHandler({ env = process.env, createClient, log = console }) {
  return async function handle(request) {
    const headers = { 'cache-control': 'no-store', 'content-type': 'application/json' };
    const respond = (status, body) => new Response(JSON.stringify(body), { status, headers });
    if (request.method !== 'POST') return respond(405, { error: 'METHOD_NOT_ALLOWED' });
    if (!authorizeDispatch(request, env)) return respond(403, { error: 'FORBIDDEN' });
    // Ignore any request payload. Caller cannot nominate route or plan IDs.
    let client;
    try {
      client = createClient(databaseConfig(env));
      await client.connect();
      const result = await reconcileDuePlans(client);
      log.info('route_plan_reconciliation', result);
      return respond(200, result);
    } catch {
      log.error('route_plan_reconciliation_failed');
      return respond(503, { error: 'RECONCILIATION_UNAVAILABLE' });
    } finally {
      if (client) await client.end().catch(() => undefined);
    }
  };
}
