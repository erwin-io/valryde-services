// Explicit loopback-only test, with migration 015 already applied. Both URLs
// must point to separate disposable DB named valryde_jobs_test, owner and
// restricted role respectively. Never grant or modify a hosted environment.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { reconcileDuePlans } from './reconcile.mjs';

const ownerUrl = process.env.TEST_JOB_OWNER_URL;
const workerUrl = process.env.TEST_JOB_WORKER_URL;
function safeLocal(value) {
  const url = new URL(value);
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname), 'loopback database required');
  assert.equal(url.pathname, '/valryde_jobs_test');
  return value;
}

test('restricted PostGIS reconciler switches event, restores Normal and ignores retries', { skip: !ownerUrl || !workerUrl }, async () => {
  const owner = new pg.Client({ connectionString: safeLocal(ownerUrl) });
  const worker = new pg.Client({ connectionString: safeLocal(workerUrl) });
  const route = randomUUID(), direction = randomUUID(), event = randomUUID();
  const normalGeometry = 'LINESTRING(123.89 10.3,123.9 10.31)';
  const eventGeometry = 'LINESTRING(123.89 10.3,123.89 10.31,123.9 10.31)';
  let normal;
  try {
    await owner.connect();
    await worker.connect();
    await owner.query('SET search_path TO dbo,public');
    assert.equal((await worker.query('SELECT current_user')).rows[0].current_user, 'valryde_operating_plan_scheduler');
    await assert.rejects(worker.query('SELECT * FROM dbo.route_operating_plans'), { code: '42501' });
    await assert.rejects(worker.query("SELECT dbo.activate_route_operating_plan($1,$2,NULL::uuid,'MANUAL')", [route,event]), { code: '42501' });
    await owner.query("INSERT INTO transit_routes(id,route_code,public_name,route_color_hex,status) VALUES($1,$2,'Jobs test','#123456','ACTIVE')", [route, 'JOBS-' + route]);
    normal = (await owner.query("UPDATE route_operating_plans SET status='APPROVED',service_type='ONE_WAY' WHERE route_id=$1 RETURNING id", [route])).rows[0].id;
    await owner.query('INSERT INTO route_operating_direction_slots(id,route_id) VALUES($1,$2)', [direction,route]);
    await owner.query("INSERT INTO route_operating_plan_directions(plan_id,route_id,direction_id,direction_label,origin_name,destination_name,geometry,corridor_m,status) VALUES($1,$2,$3,'To B','A','B',ST_GeomFromText($4,4326),100,'ACTIVE')", [normal,route,direction,normalGeometry]);
    await owner.query("UPDATE route_operating_plan_state SET default_plan_id=$2 WHERE route_id=$1", [route,normal]);
    await owner.query("SELECT activate_route_operating_plan($1,$2,NULL::uuid,'MANUAL')", [route,normal]);
    await owner.query("INSERT INTO route_operating_plans(id,route_id,name,kind,service_type,status,effective_start,effective_end,schedule_status) VALUES($1,$2,'Test event','EVENT','ONE_WAY','APPROVED',clock_timestamp()-interval '5 minutes',clock_timestamp()+interval '5 minutes','SCHEDULED')", [event,route]);
    await owner.query("INSERT INTO route_operating_plan_directions(plan_id,route_id,direction_id,direction_label,origin_name,destination_name,geometry,corridor_m,status) VALUES($1,$2,$3,'To B','A','B',ST_GeomFromText($4,4326),100,'ACTIVE')", [event,route,direction,eventGeometry]);
    const live = async () => (await owner.query('SELECT s.live_plan_id,rd.id,ST_AsText(rd.geometry) geometry FROM route_operating_plan_state s JOIN route_directions rd ON rd.route_id=s.route_id WHERE s.route_id=$1', [route])).rows[0];
    assert.deepEqual(await live(), { live_plan_id: normal, id: direction, geometry: normalGeometry });
    assert.deepEqual(await reconcileDuePlans(worker), { applied: 1, blocked: 0, skipped: 0, drained: true });
    assert.deepEqual(await live(), { live_plan_id: event, id: direction, geometry: eventGeometry });
    assert.deepEqual(await reconcileDuePlans(worker), { applied: 0, blocked: 0, skipped: 0, drained: true });
    await owner.query("UPDATE route_operating_plans SET effective_end=clock_timestamp()-interval '1 minute' WHERE id=$1", [event]);
    assert.deepEqual(await reconcileDuePlans(worker), { applied: 1, blocked: 0, skipped: 0, drained: true });
    assert.deepEqual(await live(), { live_plan_id: normal, id: direction, geometry: normalGeometry });
    assert.deepEqual(await reconcileDuePlans(worker), { applied: 0, blocked: 0, skipped: 0, drained: true });
  } finally {
    await owner.query('DELETE FROM dbo.route_directions WHERE route_id=$1', [route]).catch(() => {});
    await owner.query('DELETE FROM dbo.transit_routes WHERE id=$1', [route]).catch(() => {});
    await Promise.allSettled([worker.end(),owner.end()]);
  }
});
