import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createGateway} from './gateway.mjs';
import {privateReadSecret} from './private-live-read.mjs';
import {LiveRouteIndex} from './live-index.mjs';
import {latLngToCell} from 'h3-js';

const secret='fixture_private_read_secret_123456789';
const canonicalRoute='e5010000-0000-4000-8000-000000000001';
const id='e6000000-0000-4000-8000-000000000001', other='e6000000-0000-4000-8000-000000000002';
test('private read secret configuration rejects malformed secrets',()=>{
  assert.equal(privateReadSecret(undefined),undefined);
  assert.equal(privateReadSecret(secret),secret);
  assert.throws(()=>privateReadSecret('short'),/Invalid/);
  assert.throws(()=>privateReadSecret(secret+'\n'),/Invalid/);
});
test('actual HTTP private read requires secret, blocks browser origins, bounds scope and returns only requested current records',async()=>{
  let ready=true, waits=0, allowCold=false;
  const index=new LiveRouteIndex(), now=Date.now();
  const position={latitude:10.32,longitude:123.9,heading:45,fixTime:new Date(now).toISOString(),speedKph:7};
  for(const jeepneyId of [id,other])index.apply({schemaVersion:1,jeepneyId,directionId:'e5000000-0000-4000-8000-000000000001',
    writerFence:'1',contextVersion:'1',revision:'1',...(jeepneyId===id?{routeId:canonicalRoute}:{}),trackerStatus:'ONLINE',motionStatus:'MOVING',routeCompliance:'ON_ROUTE',
    commuterEligible:true,distanceM:0,availableUntil:new Date(now+30_000).toISOString(),position,cell:latLngToCell(position.latitude,position.longitude,7),providerId:'private-not-returned'});
  const server=createGateway({origins:new Set(),authorize:async()=>null,readRevision:async()=>0,liveIndex:index,liveReady:()=>ready,privateReadSecret:secret,waitLiveReady:async()=>{waits++;if(allowCold)ready=true;}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/ws';
  const post=(body,headers={})=>fetch(url,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+secret,...headers},body:JSON.stringify(body)});
  try{
    assert.equal((await fetch(url)).status,426);
    assert.equal((await post({jeepneyIds:[id]},{authorization:'Bearer wrong'})).status,403);
    assert.equal((await post({jeepneyIds:[id]},{origin:'https://evil.test'})).status,403);
    assert.equal((await post({jeepneyIds:[id]},{'content-type':'text/plain'})).status,415);
    assert.equal((await post({jeepneyIds:['not-a-uuid']})).status,400);
    assert.equal((await post({jeepneyIds:[id],extra:1})).status,400);
    assert.equal((await post({jeepneyIds:Array(1001).fill(id)})).status,400);
    assert.equal((await post({jeepneyIds:['z'.repeat(50000)]})).status,413);
    const response=await post({jeepneyIds:[id,id]});
    assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
    const {records}=await response.json();
    assert.equal(records.length,1);assert.equal(records[0].jeepneyId,id);assert.deepEqual(records[0].position,position);
    assert.equal(records[0].providerId,undefined);assert.equal(records[0].cell,undefined);
    assert.equal(records[0].routeId,canonicalRoute);
    const legacy=await (await post({jeepneyIds:[other]})).json();
    assert.equal(legacy.records[0].routeId,null,'old writer cannot manufacture canonical route identity');
    index.apply({schemaVersion:1,jeepneyId:id,routeId:canonicalRoute,directionId:null,writerFence:'1',contextVersion:'1',revision:'2',
      trackerStatus:'ONLINE',motionStatus:'STOPPED',routeCompliance:'UNKNOWN',commuterEligible:false,distanceM:null,
      availableUntil:new Date(now+30_000).toISOString(),position,cell:latLngToCell(position.latitude,position.longitude,7)});
    const unresolved=await (await post({jeepneyIds:[id]})).json();
    assert.equal(unresolved.records[0].directionId,null);
    assert.equal(unresolved.records[0].routeId,canonicalRoute);
    assert.equal(unresolved.records[0].routeCompliance,'UNKNOWN');
    assert.equal(unresolved.records[0].commuterEligible,false);
    assert.deepEqual(unresolved.records[0].position,position);
    const offRoute={...index.get(id),revision:'3',routeCompliance:'OFF_ROUTE',distanceM:925};
    assert.equal(index.apply(offRoute),true);
    const outside=await (await post({jeepneyIds:[id]})).json();
    assert.equal(outside.records[0].directionId,null);
    assert.equal(outside.records[0].routeId,canonicalRoute);
    assert.equal(outside.records[0].routeCompliance,'OFF_ROUTE');
    assert.equal(outside.records[0].commuterEligible,false);
    assert.equal(outside.records[0].distanceM,925);
    assert.deepEqual(outside.records[0].position,position);
    assert.equal(index.candidates('e5000000-0000-4000-8000-000000000001',position).length,1,
      'only other vehicle remains in this public direction');
    assert.ok(!index.candidates('e5000000-0000-4000-8000-000000000001',position).some(row=>row.jeepneyId===id));
    ready=false;assert.equal((await post({jeepneyIds:[id]})).status,503);assert.equal(waits,1);
    allowCold=true;assert.equal((await post({jeepneyIds:[id]})).status,200);assert.equal(waits,2);
  }finally{await new Promise(resolve=>server.close(resolve));}
});
