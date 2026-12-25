# VALRYDE Jobs Runner

Independent Vercel project. This is generic scheduled dispatch only. It does not
connect to Neon, own business data, expose a public trigger, accept arbitrary
destinations, or compute route changes. The schedule name must match a
source-registered task. Add future tasks by reviewing their source registration
and schedule configuration; never accept arbitrary URLs from payloads.

## Setup and verification

- Project root directory: `valryde-jobs-runner`. Node.js 24, framework Other.
- Install `npm ci` and run `npm test`. No ongoing Node server.
- In Vercel production only, set `OPERATING_PLAN_SCHEDULER_ORIGIN` to the approved
  scheduler production HTTPS origin (no path), and set the same random 256-bit
  `OPERATING_PLAN_SCHEDULER_SECRET` in both this project and the specific
  scheduler project's protected environment variables. Do not configure this
  secret in previews, Git, mobile/web clients, or the business API.
- Enable the Schedules public-beta capability on the existing Hobby team. The
  source configuration uses a **private function target** with the
  `schedule/v1beta` trigger, not legacy Vercel Cron Jobs. A manual HTTP request
  to the runner function should not invoke it.
- Schedule: `route-operating-plans`, every 15 minutes UTC. Verify a manual
  dashboard run (only after authorization), production execution history, and
  target function logs. No public trigger, no Vercel API token or queue.
- To pause, disable this individual Vercel Schedule; do not change API,
  Tracking Bridge, route assignments, or database configuration.

The schedule requests 2,976 runs in a 31-day month, within the current 5,000
Hobby team-wide monthly runs **if other team usage leaves headroom**. Vercel
Hobby start jitter can be up to 15 minutes, so an arbitrary event boundary may
wait up to roughly 30 minutes from the requested time, plus outage/retry delay.
The next cadence attempts pending work; no exact SLA or automatic retry is
promised. If a period passed completely, the database marks it skipped instead
of replaying historical service. Quota exhaustion can stop schedules.

Database wakeups also consume existing Neon allowance. At 0.25 CU, assuming
each poll wakes otherwise-idle compute for five minutes, 2,976 runs correspond
to approximately 62 CU-hours (upper estimate at that fixed compute size;
overlap reduces incremental use). Assess actual shared usage before release.

Official docs: [Vercel Schedules](https://vercel.com/blog/introducing-vercel-schedules),
[private scheduled functions](https://vercel.com/changelog/vercel-schedules-is-now-in-public-beta),
[Neon allowances](https://neon.com/docs/introduction/plans).
