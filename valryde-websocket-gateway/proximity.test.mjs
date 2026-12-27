import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateScope } from './mobile-scope.mjs';
import { createProximityProjection, distanceMeters } from './proximity.mjs';
const route = {kind:'route-direction',id:'d5000000-0000-4000-8000-000000000001',
  center:{latitude:10.32,longitude:123.9}};
const id = 'd6000000-0000-4000-8000-000000000001';
const time = Date.parse('2026-12-22T00:00:00Z');
function snapshot(instant, meters, extras = {}) {
  return {snapshotAt:new Date(instant).toISOString(),availability:'AVAILABLE',
    vehicles:[{jeepneyId:id,directionId:route.id,routeCompliance:'ON_ROUTE',
      availableUntil:new Date(instant+30000).toISOString(),position:{latitude:route.center.latitude+meters/111195,
        longitude:route.center.longitude,heading:0,fixTime:new Date(instant).toISOString()},secret:'not returned',...extras}]};
}
test('exact distance and hysteresis; optional estimated vehicles; no private fields',()=>{
  let now = time;
  const project = createProximityProjection(route,()=>now);
  assert.ok(Math.abs(distanceMeters(route.center,{latitude:10.32+2500/111195,longitude:123.9})-2500)<1);
  assert.equal(project(snapshot(now,2600)).vehicles[0].tier,'estimated');
  assert.equal(project(snapshot(++now,2499)).vehicles[0].tier,'live');
  const retained=project(snapshot(++now,2999)).vehicles[0];
  assert.equal(retained.tier,'live');
  assert.equal(retained.secret,undefined);
  assert.equal(project(snapshot(++now,3001)).vehicles[0].tier,'estimated');
  assert.equal(project(snapshot(++now,2700)).vehicles[0].tier,'estimated');
  assert.equal(project(snapshot(++now,5001)).vehicles.length,0);
  assert.equal(project(snapshot(++now,2400)).vehicles[0].tier,'live');
  assert.equal(project(snapshot(++now,2400,{routeCompliance:'OFF_ROUTE'})).vehicles.length,0);
  assert.equal(project(snapshot(++now,2400,{directionId:null,routeCompliance:'UNKNOWN'})).vehicles.length,0);
  assert.equal(project(snapshot(++now,2400,{directionId:null,routeCompliance:'ON_ROUTE'})).vehicles.length,0);
});
test('only bounded public display metadata is projected and metadata changes survive estimated throttling',()=>{
  let now = time; const project = createProximityProjection(route,()=>now);
  const first = project(snapshot(now,3200,{plateNo:'ABC 1234',colorHex:'#11aabb',operatorId:'private'})).vehicles[0];
  assert.equal(first.plateNo,'ABC 1234'); assert.equal(first.colorHex,'#11AABB');
  assert.equal(first.operatorId,undefined); assert.equal(first.secret,undefined);
  const changed = project(snapshot(++now,3200,{plateNo:'ABC 1234',colorHex:'#22ccdd'})).vehicles[0];
  assert.equal(changed.colorHex,'#22CCDD');
  const invalid = project(snapshot(++now,3200,{plateNo:' ',colorHex:'red'})).vehicles[0];
  assert.equal(invalid.plateNo,undefined); assert.equal(invalid.colorHex,undefined);
});
test('stale and future fixes fail closed; unavailable clears membership',()=>{
  let now=time;
  const project=createProximityProjection(route,()=>now);
  const stale=snapshot(now,100);
  stale.vehicles[0].availableUntil=new Date(now).toISOString();
  assert.equal(project(stale).vehicles.length,0);
  const future=snapshot(now,100);
  future.vehicles[0].position.fixTime=new Date(now+1000).toISOString();
  assert.equal(project(future).vehicles.length,0);
  assert.equal(project(snapshot(now,2400)).vehicles[0].tier,'live');
  assert.equal(project({...snapshot(++now,2400),availability:'UNAVAILABLE'}).vehicles.length,0);
  assert.equal(project(snapshot(++now,2600)).vehicles[0].tier,'estimated');
  assert.throws(()=>project(snapshot(now-1000,100)),/Out-of-order/);
});
test('only route center accepted; reject malformed coordinates',()=>{
  assert.deepEqual(validateScope(route),route);
  assert.equal(validateScope({...route,kind:'fleet-group'}),null);
  assert.equal(validateScope({...route,center:{latitude:91,longitude:0}}),null);
  assert.equal(validateScope({...route,center:{latitude:0,longitude:NaN}}),null);
  assert.equal(validateScope({...route,extra:true}),null);
});

test('actual websocket receives opted-in scoped snapshots, movement and revocation', {timeout:5000}, async()=>{
  const { createGateway } = await import('./gateway.mjs');
  const { createScopeReader } = await import('./mobile-scope.mjs');
  const { WebSocket } = await import('ws');
  const { once } = await import('node:events');
  const { setTimeout: delay } = await import('node:timers/promises');
  let meters=2400, revoked=false;
  const bearer='fixture-commuter-token.v1';
  const origin='https://valryde.example.test';
  const readScope=createScopeReader(origin,async(url,{headers})=>{
    assert.equal(url.href,origin+'/api/tracking/route-directions/'+route.id+'/vehicles');
    assert.equal(headers.Authorization,'Bearer '+bearer);
    if (revoked) return new Response('',{status:404});
    return Response.json({schemaVersion:1,scope:{kind:route.kind,id:route.id},...snapshot(Date.now(),meters,{plateNo:'ABC 1234',colorHex:'#11aabb'})});
  });
  const server=createGateway({origins:new Set([origin]),authorize:async()=>null,
    readRevision:async()=>0,readScope,scopePollMs:25,sessionMs:3000});
  const messages=[];
  let socket;
  try {
    server.listen(0,'127.0.0.1'); await once(server,'listening');
    socket=new WebSocket('ws://127.0.0.1:'+server.address().port+'/api/ws',{origin});
    socket.on('message',m=>messages.push(JSON.parse(m)));
    await once(socket,'open');
    socket.send(JSON.stringify({type:'authenticate',token:bearer,scope:route}));
    async function find(predicate) {
      for(let i=0;i<100;i++){ const found=messages.find(predicate); if(found)return found; await delay(10); }
      assert.fail('Expected frame not received');
    }
    await find(m=>m.type==='ready');
    const frame=await find(m=>m.type==='tracking-snapshot'&&m.vehicles[0]?.tier==='live');
    assert.equal(frame.vehicles[0].plateNo,'ABC 1234');
    assert.equal(frame.vehicles[0].colorHex,'#11AABB');
    assert.equal(frame.vehicles[0].secret,undefined);
    meters=3200;
    await find(m=>m.type==='tracking-snapshot'&&m.vehicles[0]?.tier==='estimated');
    meters=5100;
    await find(m=>m.type==='tracking-snapshot'&&m.vehicles.length===0);
    const closed=once(socket,'close');
    revoked=true;
    assert.equal((await closed)[0],1008);
  } finally {
    socket?.terminate();
    await new Promise(resolve=>server.close(resolve));
  }
});

test('moving rider preserves hysteresis membership without inventing movement',()=>{
  let now=time;
  const project=createProximityProjection(route,()=>now);
  assert.equal(project(snapshot(now,2499)).vehicles[0].tier,'live');
  project.updateCenter({latitude:route.center.latitude-450/111195,longitude:route.center.longitude});
  assert.equal(project(snapshot(++now,2499)).vehicles[0].tier,'live');
  project.updateCenter({latitude:route.center.latitude-600/111195,longitude:route.center.longitude});
  assert.equal(project(snapshot(++now,2499)).vehicles[0].tier,'estimated');
});

test('route-wide proximity keeps honest unknown direction, preserves distance tiers and updates changed direction metadata',()=>{
  let now=time;
  const wide={...route,kind:'route'};
  const project=createProximityProjection(wide,()=>now);
  const unknown={routeId:wide.id,directionId:null,routeCompliance:'UNKNOWN'};
  const first=project(snapshot(now,3200,unknown)).vehicles[0];
  assert.equal(first.directionId,null);assert.equal(first.routeId,wide.id);assert.equal(first.tier,'estimated');
  const reverse={...unknown,directionId:'d5000000-0000-4000-8000-000000000009',routeCompliance:'ON_ROUTE'};
  const changed=project(snapshot(++now,3200,reverse)).vehicles[0];
  assert.equal(changed.directionId,reverse.directionId);assert.equal(changed.routeCompliance,'ON_ROUTE');
  assert.equal(project(snapshot(++now,5001,reverse)).vehicles.length,0);
  assert.equal(project(snapshot(++now,100,{...unknown,routeCompliance:'OFF_ROUTE'})).vehicles.length,0);
});

test('route-wide optional speed validates measured number and preserves zero without expanding old scopes',()=>{
  const wide={...route,kind:'route'};
  for(const speedKph of [undefined,null,-1,0,18.75,300,301,Infinity,NaN,'35']){
    const read=snapshot(time,100,{routeId:wide.id});
    read.vehicles[0].position.speedKph=speedKph;
    const vehicle=createProximityProjection(wide,()=>time)(read).vehicles[0];
    const valid=typeof speedKph==='number'&&Number.isFinite(speedKph)&&speedKph>=0&&speedKph<=300;
    assert.equal(Object.hasOwn(vehicle.position,'speedKph'),valid);
    if(valid)assert.equal(vehicle.position.speedKph,speedKph);
    assert.equal(Object.hasOwn(createProximityProjection(route,()=>time)(read).vehicles[0].position,'speedKph'),false);
  }
});
