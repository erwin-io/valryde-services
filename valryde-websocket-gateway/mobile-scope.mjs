import { createHash } from 'node:crypto';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const kinds = new Set(['route-direction', 'route', 'fleet-group']);
const compliance = new Set(['ON_ROUTE', 'OFF_ROUTE', 'UNKNOWN']);
const limit = 512 * 1024;

export function validateScope(scope) {
  if (scope === null || typeof scope !== 'object' || Array.isArray(scope) ||
    ![2, 3].includes(Object.keys(scope).length) || !kinds.has(scope.kind) ||
    typeof scope.id !== 'string' || !uuid.test(scope.id)) return null;
  const hasCenter = Object.hasOwn(scope, 'center');
  if (Object.keys(scope).length !== (hasCenter ? 3 : 2)) return null;
  if (hasCenter && (!['route-direction','route'].includes(scope.kind) || !scope.center ||
    Object.keys(scope.center).length !== 2 || !numeric(scope.center.latitude, -90, 90) ||
    !numeric(scope.center.longitude, -180, 180))) return null;
  return { kind: scope.kind, id: scope.id.toLowerCase(), ...(hasCenter ? {
    center: { latitude: scope.center.latitude, longitude: scope.center.longitude }
  } : {}) };
}

function numeric(value, low, high) { return Number.isFinite(value) && value >= low && value <= high; }
function iso(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new Error('Invalid timestamp');
  return new Date(value).toISOString();
}

// Optional fields are additive for older API/client deployments. No arbitrary
// upstream properties are forwarded.
export function commuterPublicMetadata(row) {
  return {
    ...(typeof row?.plateNo === 'string' && row.plateNo.trim().length > 0 && row.plateNo.length <= 32
      ? { plateNo: row.plateNo.trim() } : {}),
    ...(typeof row?.colorHex === 'string' && /^#[0-9A-Fa-f]{6}$/.test(row.colorHex)
      ? { colorHex: row.colorHex.toUpperCase() } : {}),
  };
}

export function measuredSpeed(position) {
  const speed=position?.speedKph;
  return numeric(speed,0,300) ? {speedKph:speed} : {};
}

export function canonicalDigest(scope, snapshot) {
  const returned = validateScope(snapshot?.scope);
  if (snapshot?.schemaVersion !== 1 || returned?.id !== scope.id || returned.kind !== scope.kind ||
    !['AVAILABLE', 'UNAVAILABLE'].includes(snapshot.availability) || !Array.isArray(snapshot.vehicles) ||
    snapshot.vehicles.length > 1000 || (snapshot.availability === 'UNAVAILABLE' && snapshot.vehicles.length)) {
    throw new Error('Invalid tracking snapshot');
  }
  const seen = new Set();
  const rows = snapshot.vehicles.map(row => {
    const point = row?.position;
    if (typeof row?.jeepneyId !== 'string' || !uuid.test(row.jeepneyId) ||
      (row.directionId !== null && (typeof row.directionId !== 'string' || !uuid.test(row.directionId))) ||
      (row.routeId !== undefined && row.routeId !== null && (typeof row.routeId !== 'string' || !uuid.test(row.routeId))) ||
      !compliance.has(row.routeCompliance) || (row.directionId === null && row.routeCompliance === 'ON_ROUTE') || !numeric(point?.latitude, -90, 90) ||
      !numeric(point.longitude, -180, 180) || !Number.isFinite(point.heading) || point.heading < 0 || point.heading >= 360) {
      throw new Error('Invalid tracking vehicle');
    }
    const id = row.jeepneyId.toLowerCase();
    const direction = row.directionId?.toLowerCase() ?? null;
    if (seen.has(id) || (scope.kind === 'route-direction' &&
      (direction !== scope.id || row.routeCompliance !== 'ON_ROUTE' || row.routeId === null)) || (scope.kind === 'route' && (row.routeId?.toLowerCase() !== scope.id || !((direction !== null && row.routeCompliance === 'ON_ROUTE') || (direction === null && row.routeCompliance === 'UNKNOWN'))))) throw new Error('Invalid scope vehicle');
    seen.add(id);
    const metadata = ['route-direction','route'].includes(scope.kind) ? commuterPublicMetadata(row) : {};
    return [id, row.routeId?.toLowerCase() ?? null, direction, row.routeCompliance, iso(row.availableUntil), point.latitude, point.longitude,
      point.heading, iso(point.fixTime), ...(scope.kind==='route' ? [measuredSpeed(point).speedKph??null] : []), ...(['route-direction','route'].includes(scope.kind)
        ? [metadata.plateNo ?? null, metadata.colorHex ?? null] : [])];
  });
  rows.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return createHash('sha256').update(JSON.stringify([scope.kind, scope.id, snapshot.availability, rows])).digest('hex');
}

async function boundedJson(response) {
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new Error('Tracking snapshot too large');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing tracking snapshot');
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) throw new Error('Tracking snapshot too large');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks, total).toString('utf8'));
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export function createScopeReader(authOrigin, request = fetch, {includeSnapshot=false,timeoutMs=2500}={}) {
  return async (scope, token, cancel) => {
    const collection = scope.kind === 'route-direction' ? 'route-directions' : scope.kind === 'route' ? 'routes' : 'groups';
    const url = new URL('/api/tracking/' + collection + '/' + scope.id + '/vehicles', authOrigin);
    const response = await request(url, { headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store', redirect: 'error', signal: AbortSignal.any([cancel, AbortSignal.timeout(timeoutMs)]) });
    if (!response.ok) {
      await response.body?.cancel();
      if ([401, 403, 404].includes(response.status)) return null;
      throw new Error('Tracking temporarily unavailable');
    }
    const snapshot = await boundedJson(response);
    const digest = canonicalDigest(scope, snapshot);
    return scope.center || includeSnapshot ? { digest, snapshot } : digest;
  };
}
