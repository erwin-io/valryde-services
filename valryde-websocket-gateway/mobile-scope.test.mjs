import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { createGateway } from './gateway.mjs';
import { canonicalDigest, createScopeReader, validateScope } from './mobile-scope.mjs';

const origin = 'https://valryde.example.test';
const route = { kind:'route-direction', id:'d5000000-0000-4000-8000-000000000001' };
const different = { ...route, id:'d5000000-0000-4000-8000-000000000002' };
const group = { kind:'fleet-group', id:'d7000000-0000-4000-8000-000000000001' };
const commuter = 'fixture-commuter-token.v1', operator = 'fixture-operator-token.v1';
const vehicle = {
  jeepneyId:'d6000000-0000-4000-8000-000000000001',directionId:route.id,routeCompliance:'ON_ROUTE',
  availableUntil:'2026-12-22T00:00:30Z',position:{ latitude:10,longitude:123,heading:0,fixTime:'2026-12-22T00:00:00Z' },
};
const snapshot = (scope, vehicles = []) => ({ schemaVersion:1, scope, vehicles,
  snapshotAt:new Date().toISOString(), availability:'AVAILABLE' });
const changed = {type:'tracking-changed',schemaVersion:1};
const ready = mode => ({ type:'ready', schemaVersion:1, mode });
const parse = ([frame]) => JSON.parse(frame);

test('canonical snapshot stability, direction integrity, and bounded bearer-authorized REST', async () => {
  const a = snapshot(route,[vehicle]);
  const b = {...a,snapshotAt:'2026-12-22T00:00:03Z',vehicles:[{...vehicle,privateId:'ignore'}]};
  assert.equal(canonicalDigest(route,a),canonicalDigest(route,b));
  const registered = {...vehicle,plateNo:'ABC 1234',colorHex:'#aabbcc'};
  assert.notEqual(canonicalDigest(route,a),canonicalDigest(route,snapshot(route,[registered])));
  assert.notEqual(canonicalDigest(route,snapshot(route,[registered])),canonicalDigest(route,snapshot(route,[{...registered,colorHex:'#112233'}])));
  assert.equal(canonicalDigest(group,snapshot(group,[vehicle])),canonicalDigest(group,snapshot(group,[registered])));
  assert.notEqual(canonicalDigest(route,a),canonicalDigest(route,snapshot(route)));
  assert.notEqual(canonicalDigest(route,a),canonicalDigest(route,snapshot(route,[{...vehicle,availableUntil:'2026-12-22T00:00:25Z'}])));
  assert.throws(()=>canonicalDigest(route,snapshot(route,[{...vehicle,directionId:different.id}])),/Invalid scope/);
  assert.equal(validateScope({...route,id:'../'}),null);
  assert.equal(validateScope({...route,extra:true}),null);
  let response = Response.json(snapshot(group));
  const read = createScopeReader(origin, async (url, options)=>{
    assert.equal(url.href,origin+'/api/tracking/groups/'+group.id+'/vehicles');
    assert.deepEqual(options.headers,{Authorization:'Bearer '+operator});
    assert.equal(options.redirect,'error');
    assert.equal(options.cache,'no-store');
    return response;
  });
  const signal = new AbortController().signal;
  assert.equal(await read(group,operator,signal),canonicalDigest(group,snapshot(group)));
  response=new Response('',{status:404});
  assert.equal(await read(group,operator,signal),null);
  response=new Response('x'.repeat(512*1024+1));
  await assert.rejects(read(group,operator,signal),/too large/);
});

test('canonical route compatibility never turns unresolved telemetry into route-direction visibility',()=>{
  const routeId='d5010000-0000-4000-8000-000000000001';
  assert.doesNotThrow(()=>canonicalDigest(route,snapshot(route,[{...vehicle,routeId}])));
  const unknown={...vehicle,routeId,directionId:null,routeCompliance:'UNKNOWN'};
  assert.doesNotThrow(()=>canonicalDigest(group,snapshot(group,[unknown])));
  assert.throws(()=>canonicalDigest(route,snapshot(route,[unknown])),/Invalid scope/);
  const offRoute={...unknown,routeCompliance:'OFF_ROUTE'};
  assert.doesNotThrow(()=>canonicalDigest(group,snapshot(group,[offRoute])));
  assert.throws(()=>canonicalDigest(route,snapshot(route,[offRoute])),/Invalid scope/);
  assert.notEqual(canonicalDigest(group,snapshot(group,[unknown])),canonicalDigest(group,snapshot(group,[offRoute])));
  assert.throws(()=>canonicalDigest(route,snapshot(route,[{...vehicle,routeId:null}])),/Invalid scope/);
  assert.throws(()=>canonicalDigest(group,snapshot(group,[{...unknown,routeCompliance:'ON_ROUTE'}])),/Invalid tracking/);
  assert.throws(()=>canonicalDigest(route,snapshot(route,[{...vehicle,routeId:'invalid'}])),/Invalid tracking/);
  assert.notEqual(canonicalDigest(route,snapshot(route,[vehicle])),canonicalDigest(route,snapshot(route,[{...vehicle,routeId}])));
});

test('two gateway instances: authorized movement/removal, no cross-scope notice, revocation and reconnect', {timeout:5000}, async () => {
  let revoked=false, visible=[], groupVisible=[], globalRevision=0;
  const counts=new Map();
  const options={ origins:new Set([origin]), authorize:async token=>token==='fixture-admin-token.v1'?'push':'poll',
    readRevision:async()=>globalRevision,pollMs:20,scopePollMs:25,
    readScope:async(scope,token)=> {
      if (scope.id===route.id&&revoked || scope.kind==='fleet-group'&&token!==operator) return null;
      return canonicalDigest(scope,snapshot(scope,scope.id===route.id?visible:scope.id===group.id?groupVisible:[]));
    } };
  const servers=[createGateway(options),createGateway(options)], sockets=[];
  try {
    for(const server of servers) { server.listen(0,'127.0.0.1'); await once(server,'listening'); }
    async function connect(index,scope,token=commuter,mode='push',path='/api/ws') {
      const socket=new WebSocket('ws://127.0.0.1:'+servers[index].address().port+path,{origin});
      sockets.push(socket); await once(socket,'open');
      const pending=once(socket,mode?'message':'close');
      socket.send(JSON.stringify({type:'authenticate',token,...(scope?{scope}:{})}));
      const result=await pending;
      if(!mode) {assert.equal(result[0],1008);return socket;}
      assert.deepEqual(parse(result),ready(mode));
      counts.set(socket,[]);
      socket.on('message',frame=>counts.get(socket).push(JSON.parse(frame)));
      return socket;
    }
    await connect(0,group,commuter,null);
    await connect(0,{...route,id:'../'},commuter,null);
    await connect(0,route,commuter,null,'/api/admin/tracking/ws');
    const [a,b,other,owner,unscoped,admin]=await Promise.all([
      connect(0,route),connect(1,route),connect(0,different),connect(1,group,operator),
      connect(0,undefined,commuter,'poll'),connect(1,undefined,'fixture-admin-token.v1'),
    ]);
    const adminChange=once(admin,'message'); globalRevision++;
    assert.deepEqual(parse(await adminChange),changed);
    await delay(90);
    for(const s of [a,b,other,owner,unscoped]) assert.deepEqual(counts.get(s),[]);
    for(const rows of [[vehicle],[]]) {
      const updates=[a,b].map(s=>once(s,'message'));
      visible=rows;
      for(const pending of updates) assert.deepEqual(parse(await pending),changed);
    }
    const ownerChange=once(owner,'message');
    groupVisible=[{...vehicle,routeCompliance:'OFF_ROUTE'}];
    assert.deepEqual(parse(await ownerChange),changed);
    await delay(90);
    for(const s of [other,unscoped]) assert.deepEqual(counts.get(s),[]);
    for(const s of [a,b]) assert.deepEqual(counts.get(s),[changed,changed]);
    const closeA=once(a,'close');a.close();await closeA;
    const replacement=await connect(0,route);
    const closes=[replacement,b].map(s=>once(s,'close'));
    revoked=true; for(const pending of closes) assert.equal((await pending)[0],1008);
  } finally {
    sockets.forEach(s=>s.terminate());
    await Promise.all(servers.map(s=>new Promise(resolve=>s.close(resolve))));
  }
});

test('scope admission and in-flight REST caps are enforced', {timeout:8000}, async () => {
  let release, checks=0, inFlight=0, maximum=0;
  const hold=new Promise(resolve=>{release=resolve;});
  const gateway=createGateway({origins:new Set([origin]),authorize:async()=>null,readRevision:async()=>0,
    mobileLimit:2,scopeConcurrency:1,scopePollMs:100,readScope:async(scope)=>{
      checks++; maximum=Math.max(maximum,++inFlight);
      try {await hold;return canonicalDigest(scope,snapshot(scope));} finally {inFlight--;}
    }});
  const sockets=[];
  try {
    gateway.listen(0,'127.0.0.1');await once(gateway,'listening');
    async function dial() {
      const socket=new WebSocket('ws://127.0.0.1:'+gateway.address().port+'/api/ws',{origin});
      sockets.push(socket);await once(socket,'open');
      const event=Promise.race([once(socket,'message').then(parse),once(socket,'close').then(([code])=>code)]);
      socket.send(JSON.stringify({type:'authenticate',token:commuter,scope:route}));return {event};
    }
    const a=await dial(),b=await dial(),c=await dial();
    // Network delivery order is not the order dial() returned; any third admitted socket must be rejected.
    assert.equal(await Promise.race([a.event,b.event,c.event]),1013);
    assert.equal(checks,1);
    release();
    const results=await Promise.all([a.event,b.event,c.event]);
    assert.equal(results.filter(value=>value===1013).length,1);
    for(const value of results.filter(value=>value!==1013))assert.deepEqual(value,ready('push'));
    assert.equal(maximum,1);
  } finally {
    release();sockets.forEach(s=>s.terminate());await new Promise(resolve=>gateway.close(resolve));
  }
});

test('route-wide REST reader accepts both directions and honest unknown; foreign and off-route rejected', async()=>{
  const wide={kind:'route',id:'d5010000-0000-4000-8000-000000000001'};
  const unknown={...vehicle,routeId:wide.id,directionId:null,routeCompliance:'UNKNOWN'};
  assert.deepEqual(validateScope({...wide,center:{latitude:10,longitude:123}}),{...wide,center:{latitude:10,longitude:123}});
  assert.doesNotThrow(()=>canonicalDigest(wide,snapshot(wide,[{...vehicle,routeId:wide.id,directionId:different.id}])));
  assert.doesNotThrow(()=>canonicalDigest(wide,snapshot(wide,[unknown])));
  assert.throws(()=>canonicalDigest(wide,snapshot(wide,[{...unknown,routeCompliance:'OFF_ROUTE'}])),/Invalid scope/);
  assert.throws(()=>canonicalDigest(wide,snapshot(wide,[{...unknown,routeId:route.id}])),/Invalid scope/);
  const value=snapshot(wide,[unknown]);
  const read=createScopeReader(origin,async(url,options)=>{
    assert.equal(url.href,origin+'/api/tracking/routes/'+wide.id+'/vehicles');
    assert.equal(options.headers.Authorization,'Bearer '+commuter);
    return Response.json(value);
  },{includeSnapshot:true});
  assert.equal((await read(wide,commuter,new AbortController().signal)).digest,canonicalDigest(wide,value));
});

test('route-wide speed changes are reflected in digest; invalid/null and absent are equivalent',()=>{
  const wide={kind:'route',id:'d5010000-0000-4000-8000-000000000001'};
  const scoped={...vehicle,routeId:wide.id};
  const digest=speed=>canonicalDigest(wide,snapshot(wide,[{...scoped,position:{...scoped.position,speedKph:speed}}]));
  assert.notEqual(digest(undefined),digest(0));
  assert.notEqual(digest(0),digest(32));
  for(const speed of [null,-1,301,Infinity,NaN,'32'])assert.equal(digest(undefined),digest(speed));
});
