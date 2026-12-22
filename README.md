# VALRYDE Services

Main-only multi-service monorepo, using Node.js 24 and plain JavaScript (ES modules). Each service owns its package, lockfile, tests, configuration and independent deployments. No shared runtime coupling to the Fastify business API.

## Services

| Service | Directory | Purpose |
|---|---|---|
| valryde-websocket-gateway | `services/valryde-websocket-gateway` | Authenticated WebSocket delivery, scoped and proximity-aware tracking, Redis/H3 fanout candidate, reconnect and fallback |

Deploy each service separately by selecting its directory as the Vercel project root. No new branches. No secrets in Git; use each service's `.env.example` as the configuration template. `npm run test:gateway` runs the first service tests after `npm run install:gateway`.

The Fastify API retains business REST contracts and PostgreSQL schema; the Tracking Bridge owns GPS ingestion. Hosted deployment and end-to-end acceptance are separate from repository initialization.
