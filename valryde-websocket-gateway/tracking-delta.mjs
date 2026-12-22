// Per-authorized-socket baseline. Both wire modes derive from exactly the
// same proximity projection; no unfiltered coordinates reach this encoder.
export function createDeltaEncoder() {
  let baseline;
  let sequence = 0;
  return projected => {
    const rows = new Map(projected.vehicles.map(vehicle => [vehicle.jeepneyId, {
      vehicle, digest: JSON.stringify(vehicle),
    }]));
    if (baseline === undefined || baseline.centerVersion !== projected.centerVersion) {
      sequence = 0;
      baseline = { centerVersion: projected.centerVersion, availability: projected.availability, rows };
      return { ...projected, delivery: 'delta-v1', sequence };
    }
    const positions = [];
    const removedVehicleIds = [];
    for (const [id, row] of rows) {
      if (baseline.rows.get(id)?.digest !== row.digest) positions.push(row.vehicle);
    }
    for (const id of baseline.rows.keys()) if (!rows.has(id)) removedVehicleIds.push(id);
    if (!positions.length && !removedVehicleIds.length && baseline.availability === projected.availability) return null;
    if (!Number.isSafeInteger(sequence + 1)) throw new Error('Tracking sequence exhausted');
    sequence++;
    baseline = { centerVersion: projected.centerVersion, availability: projected.availability, rows };
    return { type: 'tracking-delta', schemaVersion: 1, scope: projected.scope,
      centerVersion: projected.centerVersion, sequence, snapshotAt: projected.snapshotAt,
      availability: projected.availability, positions, removedVehicleIds };
  };
}
