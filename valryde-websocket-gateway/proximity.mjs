import { commuterPublicMetadata, measuredSpeed } from './mobile-scope.mjs';

const earthRadiusMeters = 6_371_008.8;
const rad = degrees => degrees * Math.PI / 180;
export function distanceMeters(a, b) {
  const dlat = rad(b.latitude - a.latitude), dlon = rad(b.longitude - a.longitude);
  const h = Math.sin(dlat / 2) ** 2 + Math.cos(rad(a.latitude)) *
    Math.cos(rad(b.latitude)) * Math.sin(dlon / 2) ** 2;
  return 2 * earthRadiusMeters * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h))));
}

// Every projection follows a server-authorized direction. Nearby scope adapts by
// the explicitly supplied center; route-only scope emits measured fixes without
// geographic filtering or collecting the rider location.
export function createProximityProjection(scope, now = Date.now) {
  let live = new Set();
  let estimates = new Map();
  let lastSnapshotAt = -Infinity;
  let center = scope.center;
  let centerVersion = 0;
  const project = snapshot => {
    const instant = now(), snapshotAt = Date.parse(snapshot.snapshotAt);
    if (!Number.isFinite(snapshotAt) || snapshotAt < lastSnapshotAt) throw new Error('Out-of-order snapshot');
    lastSnapshotAt = snapshotAt;
    const nextLive = new Set(), nextEstimates = new Map(), vehicles = [];
    for (const row of snapshot.availability === 'AVAILABLE' ? snapshot.vehicles : []) {
      const id = row.jeepneyId;
      const fixTime = Date.parse(row.position.fixTime), expiry = Date.parse(row.availableUntil);
      if (!Number.isFinite(fixTime) || !Number.isFinite(expiry) || fixTime > instant ||
        instant - fixTime >= 30_000 || expiry <= instant || (scope.kind==='route'
          ? row.routeId!==scope.id || !((typeof row.directionId==='string' && row.routeCompliance==='ON_ROUTE') ||
              (row.directionId===null && row.routeCompliance==='UNKNOWN'))
          : row.routeCompliance !== 'ON_ROUTE' || typeof row.directionId !== 'string' || row.directionId.toLowerCase() !== scope.id)) continue;
      const position = { latitude: row.position.latitude, longitude: row.position.longitude,
        heading: row.position.heading, fixTime: row.position.fixTime,
        ...(scope.kind==='route'?measuredSpeed(row.position):{}) };
      const publicRow = { jeepneyId: id, ...(scope.kind==='route'?{routeId:row.routeId}:{}), directionId: row.directionId, routeCompliance: row.routeCompliance,
        ...commuterPublicMetadata(row), availableUntil: row.availableUntil, position };
      if (!center) { vehicles.push({ ...publicRow, tier: 'live' }); continue; }
      const d = distanceMeters(center, row.position);
      const isLive = d <= (live.has(id) ? 3000 : 2500);
      if (!isLive && d > 5000) continue;
      // Distant relevant vehicles remain estimates; never invent coordinates.
      const projected = { ...publicRow, tier: isLive ? 'live' : 'estimated',
        distanceMeters: Math.round(d) };
      if (isLive) {
        nextLive.add(id);
        vehicles.push(projected);
      } else {
        const previous = estimates.get(id);
        // Update estimates no more often than 30s; never extend their actual expiry.
        const retain = previous && instant - previous.emittedAt < 30_000 &&
          Date.parse(previous.row.availableUntil) > instant && previous.row.plateNo === projected.plateNo &&
          previous.row.colorHex === projected.colorHex && previous.row.directionId === projected.directionId &&
          previous.row.routeCompliance === projected.routeCompliance;
        const sample = retain ? previous : { row: projected, emittedAt: instant };
        nextEstimates.set(id, sample);
        vehicles.push(sample.row);
      }
    }
    live = nextLive;
    estimates = nextEstimates;
    vehicles.sort((a, b) => a.jeepneyId.localeCompare(b.jeepneyId));
    return { type: 'tracking-snapshot', schemaVersion: 1, scope: { kind: scope.kind, id: scope.id },
      centerVersion, snapshotAt: snapshot.snapshotAt, availability: snapshot.availability, vehicles };
  };
  project.updateCenter = next => { center = next; centerVersion++; estimates.clear(); };
  return project;
}
