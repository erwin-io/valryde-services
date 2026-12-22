# Headless proximity movement acceptance
Synthetic development-only workload using the existing documented Parkmall→Urgello
one-way route fixture plus deterministic radial probes. Tests cover 23 named
scenario families; no physical phone or production test-location feature.

```
node --test realtime/proximity-acceptance/scenarios.test.mjs
node realtime/proximity-acceptance/run.mjs /absolute/path/to/disposable-stack-adapter.mjs
```

Fixture tests validate the generator, not backend acceptance. A real-stack
adapter exports default {environment:'disposable-loopback', beginScenario,
advance, endScenario}. beginScenario seeds synthetic route/vehicle mappings and
provides loopback wsUrl and allowed origin, fixture token (no login simulation),
directionId and mapping of scenario labels to real synthetic jeepney UUIDs.
advance(step, config, {duplicate}) uses actual ingest and real timestamp
progression. Must reset each scenario and never point production datastore.
No tokens are printed. The test runner connects a real WebSocket and verifies
explicit independent expected tiers, vehicle identities and measured live
coordinates. Missing adapter, invalid fixture, dead socket or wrong result
fails; tests are not marked passing without a real gateway. Network latency,
duplicate sends and reconnect are client-side fault injection. A 1000-vehicle snapshot checks selection, not throughput. Sustained real
load and an actual network proxy test are separate from fixture smoke.

The mobile repo validation requires the actual adaptive UI capability and
external browser geolocation automation against the disposable backend; no
mock-location environment settings in production apps. Hardware acceptance
belongs exclusively to tracker #72. Real app login is intentionally not part
of this simulator's movement cases; use an already established fixture session.

For the gateway-only proof (an injected upstream REST-snapshot fixture, not actual ingest):

    PROXIMITY_GATEWAY_MODULE=./realtime/gateway.mjs node realtime/proximity-acceptance/run.mjs realtime/proximity-acceptance/gateway-fixture.mjs

## Real authenticated cloud browser

Run `browser-adaptive-real.cjs` in the same isolated disposable network namespace as
real Fastify and gateway. Provide existing fixture credentials solely to establish
a real session, not to simulate login. Build the actual commuter app with
`ng build --configuration development`; the external harness sets the existing
gateway configuration via Angular debug API, without introducing production mock
location controls. It uses a literal HTTPS loopback proxy origin
`https://127.0.0.1:18443` (gateway must authorize that test origin) and external
Playwright geolocation. Set `PROXIMITY_COMMUTER_DEV_BUILD`,
`PLAYWRIGHT_CHROMIUM_EXECUTABLE`, `PROXIMITY_API_PORT`,
`PROXIMITY_GATEWAY_PORT`, `PROXIMITY_FIXTURE_EMAIL`,
`PROXIMITY_FIXTURE_PASSWORD`, `PROXIMITY_ROUTE_ID`,
`PROXIMITY_DIRECTION_ID`, `PROXIMITY_NEAR_LAT`, and
`PROXIMITY_NEAR_LON`. These test-runner environment arguments are not app
settings. Keep the simulated vehicle's actual Traccar fixes flowing during the test.
The test checks explicit location consent, real socket marker tiers and MapLibre
source changes, movement-triggered centerVersion, return to proximity and teardown.

`browser-driver-real.cjs` uses the existing actual Driver fixture account;
provide `PROXIMITY_DRIVER_BUILD`, `PROXIMITY_API_PORT`,
`PLAYWRIGHT_CHROMIUM_EXECUTABLE`, and `PROXIMITY_FIXTURE_PASSWORD`
in the same disposable namespace. It confirms the real driver route map uses
authorized route geometry and does not use phone GPS. It does not claim an
unimplemented live driver marker. The separate production build browser smoke
`browser-smoke.cjs` verifies actual application startup and external browser
geolocation, not authenticated live map E2E.

These tests are disposable cloud software evidence only; actual #72 physical
device acceptance remains separate.

## Actual full-stack functional and paced load harness

`run-real-stack.sh` creates a **new** disposable cloud service data directory
and runs actual Traccar, PostgreSQL/PostGIS, Redis, Bridge, Fastify and native WSS
in the same isolated process namespace. Never point at production, a developer's
physical PC, or another agent's service data. It uses the separately prepared
cloud runtime `aptlocal/runtime` and Traccar installation
`adaptive-services/traccar` as read-only binaries/config templates. Prepare frozen
`proximity-final-api` and `proximity-final-bridge` source checkouts with the
approved candidate revisions and installed lockfile dependencies. For this
test cycle those source refs were API 0fb4ffa and Bridge f5ef58c; an earlier
functional pass used the preceding 0ee7ae3 / bebe17f candidates. Runtime must
be installed again if the cloud executor is reprovisioned.

The full suite seeds actual synthetic approved vehicle applications, GPS
mappings and route assignments, then sends OsmAnd telemetry through actual
Traccar. Its tests assert real hot-store fixes and authenticated WSS visibility
across movement, boundary hysteresis, privacy, stale expiry/recovery,
route deviation, out-of-order and invalid fixes, duplicate/delay, disconnect
and authenticated reconnection. Cases 24 and 25 exercise real bidirectional TCP
latency and a forced partition, not just mocked transport events. Case 26
requires a configured test-only Traccar no-report timeout; HTTP trackers go
unknown when no data arrives, not TCP-offline. Physical #72 remains separate.

```
# Small complete functional suite; defaults to 600 s Traccar unknown timeout
PROXIMITY_LOAD_TRACKERS=12 PROXIMITY_LOAD_VIEWERS=4 PROXIMITY_LOAD_WAVES=1 bash run-real-stack.sh
# Real unknown status in isolated test stack
PROXIMITY_LOAD_TRACKERS=12 PROXIMITY_TRACCAR_STATUS_TIMEOUT=15 PROXIMITY_CASE_FILTER=26 bash run-real-stack.sh
# Representative route-scoped load, 100 fixes/s requested over three actual waves
PROXIMITY_LOAD_TRACKERS=1000 PROXIMITY_LOAD_VIEWERS=12 PROXIMITY_LOAD_ROUTE_GROUPS=20 PROXIMITY_LOAD_BATCH=10 PROXIMITY_LOAD_WAVES=3 PROXIMITY_CASE_FILTER=23 bash run-real-stack.sh
# Worst case: 1000 vehicles on one selected shared route
PROXIMITY_LOAD_TRACKERS=1000 PROXIMITY_LOAD_VIEWERS=12 PROXIMITY_LOAD_ROUTE_GROUPS=1 PROXIMITY_LOAD_BATCH=100 PROXIMITY_LOAD_WAVES=3 PROXIMITY_CASE_FILTER=23 bash run-real-stack.sh
```

The representative 20 scopes simulate route separation over the verified
Cebu geometry; these are synthetic route identities rather than 20 independently
surveyed Cebu roads. No user/device credentials or actual locations are used.
The configured 12-viewer pilot is intentionally bounded by the existing API
rate limiter and is not 60,000-viewer or production sizing evidence. The
harness records accepted fixes, actual send rate, Traccar HTTP response
P95 (not GPS-to-viewer latency), time until all fixes observed in Redis, actual
admitted viewers, live delivery checks and socket frame/byte/close metrics.
It exits nonzero for failed cases, records failures even when partial work
passes, and never marks a timed-out case successful.

## Hosted manual acceptance workflow

Run **Proximity software acceptance (isolated real stack)** from the API main branch,
using the `workflow_dispatch` profile `functional`, `representative`, `extreme`,
`ramp`, or `unknown` and the delivery mode `delta` (default) or `snapshot`.
The public sibling Bridge main must contain the corresponding validated changes.
Pin the exact verified Bridge main commit in the checkout step when integrating
the final candidate. No additional checkout credential is required.
There are no production data, provider keys, deployment steps, or real users.
The generated bounded synthetic JSON/log evidence and exact API/Bridge refs
are retained for 14 days. The workflow is manual so normal CI does not incur
the heavy integration cost. Results certify only the measured workload, never
33k/60k production concurrency or physical-device behavior.
