# VALRYDE Operating Plan Scheduler

Independent, on-demand Vercel function called only by the registered jobs
runner. The business API records plans and requested effective dates; the
scheduler does not change those business contracts. It calls the existing
migration-015 due-only SQL function. It owns no tables, queues, cache, or
always-on server. No public route-plan or direction inputs are accepted.

## Deployment (approval required)

- Project root directory: `valryde-operating-plan-scheduler`; Node.js 24, framework Other.
- Run `npm ci` and `npm test`.
- Confirm migration 015 exists on the intended production database and the
  reconciler retains `SECURITY DEFINER` plus trusted fixed search_path. Do not
  change the API owner, Bridge role, or schema.
- Provision a plain restricted SQL LOGIN role named
  `valryde_operating_plan_scheduler` **only after approval** through the
  authorized database administrator connection. Do not create it through a
  managed role wizard if that automatically grants elevated Neon role
  membership. Generate a random password directly in the approved secret
  provisioning flow, never in terminal output, logs, Git or chat. The role
  should be NOINHERIT, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION,
  NOBYPASSRLS and have no role memberships. Run the reviewed
  `grant-scheduler.sql` against the actual `valrydedb` after the role exists.
  It grants only CONNECT, dbo USAGE and EXECUTE on the due-only function.
- Set sensitive `JOBS_DATABASE_URL` for that dedicated login, database
  `valrydedb`, using the existing Neon endpoint and `sslmode=verify-full`
  (or require; the client explicitly verifies the server certificate and
  hostname). Never use the API owner URL or Tracking Bridge credentials.
- Set `OPERATING_PLAN_SCHEDULER_SECRET` to the same 256-bit random base64url
  value used by the runner. Configure both variables in production only.
- The public HTTP entry point `POST /api/reconcile` rejects unauthorized or
  non-production invocations before opening a database connection. It cannot
  take a route ID, date override, plan ID, SQL, or callback URL.
- Verify unauthenticated POST/GET are 403/405, then verify an approved runner
  dashboard execution. Worker logs record only aggregates and redacted
  errors, not credentials, geometry, vehicle identity or route information.
  A successful execution can report blocked/skipped rows; inspect the plan
  status in Web Admin rather than implying every due row activated.

The scheduler scopes each invocation to at most ten sequential, individually
committed reconciliations, starts no new query after the 12-second budget,
and uses short database/query/lock timeouts. SQL handles actual due periods,
assignment safety and atomic projection. Repeated scheduler invocations
should make no duplicate transition; blocked candidates remain eligible
for later retry. No permanent processing state outside the existing plan
record. To disable the feature, pause the jobs runner schedule.

The optional local integration test requires an already migrated disposable
PostGIS database whose exact name is `valryde_jobs_test`, on loopback, plus
a local-only restricted role and URL; never target a production database.
See the test's setup comment. No hosted production credentials are needed.
