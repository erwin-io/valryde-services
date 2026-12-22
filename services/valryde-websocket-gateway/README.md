# VALRYDE WebSocket Gateway

An independently deployable Node.js 24 JavaScript service for authenticated native WebSockets and Redis/H3 fan-out. Extracted from VALRYDE API main `544c0bc97d97ac88026fe3e118589171bc97db8a`. Existing API integration harness remains until cutover is verified.

## Run locally (Windows, macOS, Linux)

1. Install Node.js 24 and run `npm ci` inside this service directory.
2. Copy `.env.example` to `.env` and set the exact API origin and browser origins, a dedicated query-free PostgreSQL reader URL (only USAGE on dbo and SELECT on dbo.admin_tracking_ws_revision), and a dedicated Redis ACL credential. Local Redis may use redis://127.0.0.1; external Redis must use rediss:// with certificate validation. The API and Redis must be reachable. Never use the DB owner credentials.
3. Run `npm start`. The gateway listens on 127.0.0.1:8092 by default. Clients connect to ws://127.0.0.1:8092/api/ws.
4. Run `npm test`. For real Redis tests set TEST_REDIS_URL to a disposable loopback Redis instance; never use a production Redis instance.

## Vercel

Import `erwin-io/valryde-services` (main), project name `valryde-websocket-gateway`, root `services/valryde-websocket-gateway`, framework Other, Node.js 24.x, Fluid Compute enabled. Use automatic npm dependency install (or npm ci); no build output directory. Add VALRYDE_AUTH_ORIGIN, VALRYDE_GATEWAY_ALLOWED_ORIGINS, VALRYDE_GATEWAY_DATABASE_URL and VALRYDE_GATEWAY_REDIS_URL before deployment. HTTPS exact origins and TLS-backed external credentials are mandatory. The default HTTP server export at api/ws.js handles the native upgrade; local and Vercel share runtime.mjs. Socket sessions renew after 60 seconds; allow reconnect and REST reconciliation. Hosted runtime and scoped GPS delivery still require verification. Do not deploy or seed production as part of tests.

## Wire protocol and acceptance

The first client frame is an authenticated bearer token; user scopes are confirmed by Fastify, never trusted from the client alone. Redis supplies private latest-state data and pub/sub, not authorization. Invalid, stale and unauthorized positions fail closed. Centered route subscribers negotiate tracking-delta-v1 to receive snapshots and changed vehicles/removals only. Legacy clients continue receiving coordinate-free invalidation or bounded fallback. No GPS history in Redis.

See the original integration specification in `docs/legacy-integration.md` for protocol details and previous actual-stack acceptance context. The old real-stack suite stays in the API repository until the cross-repository migration is verified. The deterministic movement fixture under proximity-acceptance is test-only, not a runtime service.
