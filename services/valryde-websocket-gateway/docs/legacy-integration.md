# VALRYDE WebSocket Gateway

Independent JavaScript service extracted from VALRYDE API main `544c0bc97d97ac88026fe3e118589171bc97db8a`. This is the source for the approved services monorepo; the API retains its existing integration harness until the migration is verified.

Vercel project: `valryde-websocket-gateway`; Root Directory: `services/valryde-websocket-gateway`; Node.js 24.x. The Vercel entrypoint and local Node.js command use the same authenticated Redis/H3 gateway runtime. Hosted internet acceptance remains pending. Do not publish or use owner DB credentials. Test fixtures are not production services.

# Native Vercel WebSocket replacement
Run `npm ci && npm test` here. Configure this directory as the Root Directory of a separately authorized Vercel preview, with Fluid Compute. Its Node HTTP-server entry is `api/ws.js`. Do not provision or deploy to production without explicit authorization. Use the gateway preview's explicit WSS origin initially; only configure a same-domain rewrite after proving it preserves Upgrade. See https://vercel.com/docs/functions/websockets.

Provision migration 010 in a disposable VALRYDE database. The gateway uses a dedicated verified TLS DB URL with a role granted only schema USAGE and SELECT on dbo.admin_tracking_ws_revision. The gateway auth origin must be the matching Fastify preview that provides GET /api/auth/me. Configure exact HTTPS browser origins in VALRYDE_GATEWAY_ALLOWED_ORIGINS. Never log session tokens or place them in URLs. Keep environment values out of source, build logs and client config.

First frame: `{"type":"authenticate","token":"<access bearer>"}`. The response is `{"type":"ready","schemaVersion":1,"mode":"push"|"poll"}`. Admin gets push; authenticated commuter, driver and operator are polling-only and never receive platform-wide invalidation timing. Unauthorized attempts close 1008. Admin without a scope gets `{"type":"tracking-changed","schemaVersion":1}`; no location, vehicle ID, revision or token is sent. Each client fetches the authorized REST snapshot on ready/reconnect/change; continue bounded fallback polling, with jitter and stale expiration. The socket closes after 60 seconds to reauthenticate. Unscoped mobile clients remain polling-only. A scoped mobile client can subscribe as described below.

The invalidation revision advances in the same transaction as tracking writes, and every gateway instance reads committed state. The one-row counter is intentionally simple: benchmark writer lock contention under realistic telemetry before rollout, or replace this handoff with tested partitioned post-commit invalidation. Check hosted upgrade, preview credentials and two isolated instances against one staging database before claiming deployment acceptance.

## Mobile scoped subscription

Open `/api/ws` and send exactly one frame: `{"type":"authenticate","token":"<bearer>","scope":{"kind":"route-direction","id":"<uuid>"}}`. For a fleet group use `"fleet-group"`. Only one scope is accepted; reconnect to change scope. The gateway asks Fastify for the exact scoped snapshot with this bearer, then sends `ready/push` only if accepted. Unauthorized or revoked scopes close 1008; temporary failures or capacity close 1013. Reconcile the authorized REST snapshot on ready, reconnect, or each coordinate-free `tracking-changed` frame. Clear markers at `availableUntil` even without a frame. Discard pending REST work for replaced scopes and use jittered bounded REST while reconnecting.

Mobile compares only each subscriber's own allowlisted canonical snapshot. Order, response timestamp and unknown fields do not influence the digest. Addition, removal, expiry, coordinates or that scope's availability can trigger a signal. The digest and data stay server-side. A bridge outage can affect the availability of several scopes independently.

This is bounded, polling-backed invalidation, not per-fix push: maximum four mobile sockets and three concurrent scope GETs per gateway instance, one recheck per socket every eight seconds after each result, 2.5s HTTP timeout and 512 KiB body cap. Four connected clients use about 30 GETs/min per worker before reconnects and client reads. Fastify rate limits remain unchanged. Measure aggregate IP limits, rate-limit behavior under scale and reauthorization latency before raising caps; consider a privacy-preserving scope-indexed post-commit feed at scale. Hosted preview WSS upgrade, browser integration, and two-instance staged verification remain separate release gates.

## Opt-in adaptive commuter projection (development slice)
Authenticate with scope `{"kind":"route-direction","id":"<uuid>","center":{"latitude":10.32,"longitude":123.9}}`.
An authorized subscriber gets the normal ready frame, then a
`tracking-snapshot` frame with scope, snapshotAt, availability, vehicles,
original measured position/expiry and each marker's `tier` (live or estimated)
and `distanceMeters`. Send `{"type":"update-center","center":{"latitude":10.33,"longitude":123.9}}`
at most once per second after the initial snapshot to update rider position;
switch routes by reconnecting. Never include the center in URLs or responses.
Live entry at <=2.5 km, existing live retained <=3 km, other relevant <=5km
estimated from real positions, beyond 5 km excluded. Expired, off-route and
unavailable positions are never presented as live. Estimated samples never
extend their measured expiry. Pause animation independently at expiry.
Legacy uncentered scoped subscriptions and Admin behavior are unchanged.

This opt-in slice uses the existing bounded authorized REST rechecks. It is not
the production Redis-driven/H3 shared fan-out, and it does not activate a
checkpoint reduction. Development fixture acceptance does not certify
mobile UI, Traccar ingest integration, hosted Vercel, production load or devices.
Run `npm test` and, from this service directory, the scenario transport suite using:
`PROXIMITY_GATEWAY_MODULE=./gateway.mjs node proximity-acceptance/run.mjs proximity-acceptance/gateway-fixture.mjs`.

Each adaptive snapshot includes `centerVersion` (zero after authenticate,
incremented on each accepted center update). Discard snapshots from an
older center version after changing the viewing center.

## Optional private Redis/H3 long-running gateway
`node service.mjs` is a separate loopback-only process intended for a TLS
reverse proxy in isolated development first. Configure exact allowed origins,
the dedicated revision DB reader, and `VALRYDE_GATEWAY_REDIS_URL` (rediss with
certificate validation except loopback). Do not deploy without approval.

One private subscription and local H3 route index per process overlays only
vehicles authorized by the actual REST snapshot, and only matching
writer/context generation and measurement. Original REST lease/expiry bounds
are never extended by Redis. The 8-second REST entitlement refresh remains;
an update never triggers a new REST query for each viewer. Redis unavailability
clears adaptive state; no durable checkpoint is advertised as live. Initial
subscribe-before-scan and version fencing prevent older scan rows overriding
newer events. H3 is only a conservative regional candidate filter; exact
geodesic filtering controls proximity.

This is a bounded development mode, not production capacity or a completed
checkpoint-density cutover. Legacy SQL still writes each committed fix.

### Real cloud acceptance
The companion `scripts/proximity-real-stack-smoke.mjs` is guarded to a clean
loopback `valryde_test` PostgreSQL and private Redis/Traccar fixture. It uses
real tracked positions, not a frontend mock GPS endpoint. Optional
`PROXIMITY_USE_HOT_READER=yes` selects injected entitlement-based Redis readers,
`PROXIMITY_USE_REDIS_INDEX=yes` selects shared indexed fanout, and
`PROXIMITY_USE_CHECKPOINT_CANDIDATE=yes` activates the Bridge's restricted
loopback test-only reduced-checkpoint path. The latter also requires the hot
reader. A browser harness may be started in the same disposable namespace
to inject test navigation GPS externally without production app switches.
No physical-device or production deployment certification is implied.

`PROXIMITY_TEST_RESTART=yes` exercises actual Bridge restart and recovery of
an anchored, unchanged-context Traccar tail under a newer writer fence.
Routine restart and subsequent genuine fix passed against loopback Traccar,
PostGIS and Redis; a real DB test also verifies atomic historical transition
persistence and no duplicate on retry. Ambiguous history or unverified
status/material changes fail closed pending comprehensive recovery parity.

The shared live feed batches high-frequency movement deltas into a latest
snapshot per authorized socket at most once every 500 ms (explicit center
changes and live-store outage are handled immediately). This avoids serializing
a complete marker list once per tracker fix. Production bandwidth and sustained
1000-tracker load with realistic viewer distributions still require measured
acceptance; no unbounded socket or public rate-limit increase is implied.

### Negotiated adaptive delta delivery
A centered route client may send `capabilities: ["tracking-delta-v1"]` along with the normal authenticate token and validated scope. Without negotiation the legacy snapshot wire format is unchanged. The first scoped projection and each center-version change produce a full `tracking-snapshot` with `delivery: "delta-v1"` and `sequence: 0`. Incremental `tracking-delta` frames carry the same scope, centerVersion, snapshotAt and availability, monotonically increasing sequence, `positions` (complete changed vehicle rows) and `removedVehicleIds` (jeepney IDs). No-op updates send no frame. An unavailable projection removes previously visible vehicles. Consumers must reject a missing or out-of-order sequence without retaining stale live markers and reconnect to recover a new full baseline. The encoder only sees already-authorized projections and never broadens subscriptions. Center updates reset the baseline, not authorization. Redis events remain coalesced at the configured bounded interval.
