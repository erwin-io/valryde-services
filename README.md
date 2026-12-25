# VALRYDE Services

Main-only multi-service monorepo, using Node.js 24 and plain JavaScript (ES modules). Each service owns its package, lockfile, tests, configuration and independent deployments. No shared runtime coupling to the Fastify business API.

## Services

| Service | Directory | Purpose |
|---|---|---|
| valryde-jobs-runner | `valryde-jobs-runner` | Private Vercel Schedules dispatch of source-registered jobs |
| valryde-operating-plan-scheduler | `valryde-operating-plan-scheduler` | Authenticated on-demand due-only route plan reconciliation |
| valryde-websocket-gateway | `valryde-websocket-gateway` | Authenticated WebSocket delivery, scoped and proximity-aware tracking, Redis/H3 fanout candidate, reconnect and fallback |

Deploy each service separately by selecting its directory as the Vercel project root. No new branches. No secrets in Git; use each service's `.env.example` as the configuration template. No root package.json, npm workspace, shared lockfile, or shared node_modules. Each individual service is independently installable and runnable: open its directory and run `npm ci` and `npm test`; the gateway also supports `npm start`. The job services run as on-demand Vercel Functions, not persistent servers.

The Fastify API retains business REST contracts and PostgreSQL schema; the Tracking Bridge owns GPS ingestion. Hosted deployment and end-to-end acceptance are separate from repository initialization.
