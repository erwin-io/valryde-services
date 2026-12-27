import {test} from 'node:test';
import assert from 'node:assert/strict';
import {latLngToCell} from 'h3-js';
import {LiveRouteIndex,loadLiveRouteIndex} from './live-index.mjs';
import {EventEmitter} from 'node:events';
import {setTimeout as pause} from 'node:timers/promises';
const route='d5000000-0000-4000-8000-000000000001',other='d5000000-0000-4000-8000-000000000002';
const center={latitude:10.32,longitude:123.9};
const id=n=>'d6000000-0000-4000-8000-'+n.toString().padStart(12,'0');
const start=Date.parse('2026-12-22T00:00:00Z');
const row=(n,meters,overrides={})=>{
  const position={latitude:center.latitude+meters/111195,longitude:center.longitude,heading:40,fixTime:new Date(start).toISOString()};
  return {schemaVersion:1,jeepneyId:id(n),writerFence:'9007199254740993',revision:'9007199254740994',
    contextVersion:'1',directionId:route,routeCompliance:'ON_ROUTE',trackerStatus:'ONLINE',commuterEligible:true,position,
    cell:latLngToCell(position.latitude,position.longitude,7),availableUntil:new Date(start+30000).toISOString(),...overrides};
};
test('shared H3 candidate index retains precise route boundary and rejects out-of-order versions',()=>{
  let now=start; const index=new LiveRouteIndex(()=>now);
  const updates=[]; index.subscribe(route,()=>updates.push('route'));
  for(let n=1;n<=1000;n++)assert.equal(index.apply(row(n,n*10)),true);
  const actual=index.candidates(route,center).map(v=>v.jeepneyId);
  assert.ok(actual.includes(id(499)));assert.ok(!actual.includes(id(501)));
  assert.equal(index.apply(row(1,9000,{revision:'9007199254740993'})),false);
  assert.ok(index.candidates(route,center).some(v=>v.jeepneyId===id(1)));
  assert.equal(index.apply(row(1,100,{directionId:other,revision:'9007199254740995'})),true);
  assert.ok(!index.candidates(route,center).some(v=>v.jeepneyId===id(1)));
  assert.ok(index.candidates(other,center).some(v=>v.jeepneyId===id(1)));
  assert.equal(updates.length,1001);
  now+=30001;index.expire();assert.equal(index.candidates(route,center).length,0);
  assert.equal(index.candidates(other,center).length,0);
});
test('stale, malformed cell, tombstone, revision and index reset are fail-closed',()=>{
  const index=new LiveRouteIndex(()=>start);
  assert.equal(index.apply(row(1,10,{cell:'not-a-cell'})),false);
  assert.equal(index.apply(row(1,10)),true);
  assert.equal(index.apply(row(1,10,{position:null,availableUntil:null,revision:'9007199254740995'})),true);
  assert.equal(index.candidates(route,center).length,0);
  assert.equal(index.apply(row(1,10)),false);
  index.reset();assert.equal(index.candidates(route,center).length,0);
});

test('area subscribers are grouped by shared H3 cell; departure notifies old viewers only once',()=>{
  const index=new LiveRouteIndex(()=>start);
  let near=0,far=0;
  index.subscribeArea(route,center,()=>near++);
  index.subscribeArea(route,{latitude:10.7,longitude:124.3},()=>far++);
  const initial=row(1,100);
  index.apply(initial);
  expectNear();
  index.apply(row(1,200,{revision:'9007199254740995'}));
  assert.equal(near,2);assert.equal(far,0);
  index.apply(row(1,45000,{revision:'9007199254740996'}));
  assert.equal(near,3);assert.equal(far,0);
  assert.equal(index.candidates(route,center).length,0);
  function expectNear(){assert.equal(near,1);assert.equal(far,0);}
});

const redisUrl=process.env.TEST_REDIS_URL;
if(redisUrl&&!['127.0.0.1','localhost','[::1]'].includes(new URL(redisUrl).hostname)){
  throw new Error('Use isolated loopback Redis only');
}
test('actual Redis: two independent indexes receive shared updates; reconnect rebuild drops old data', {skip:!redisUrl,timeout:5000}, async()=>{
  const {createClient}=await import('redis');
  const {randomUUID}=await import('node:crypto');
  const {setTimeout:delay}=await import('node:timers/promises');
  const {loadLiveRouteIndex,liveChannel}=await import('./live-index.mjs');
  const command=createClient({url:redisUrl}), sub1=command.duplicate(), sub2=command.duplicate();
  await Promise.all([command.connect(),sub1.connect(),sub2.connect()]);
  const id=randomUUID(),key='valryde:tracking:v1:vehicle:{'+id+'}:latest',clock=Date.now();
  const base={...row(1,100),jeepneyId:id,availableUntil:new Date(clock+25000).toISOString(),
    position:{...row(1,100).position,fixTime:new Date(clock).toISOString()}};
  let hub1,hub2;
  const i1=new LiveRouteIndex(),i2=new LiveRouteIndex();
  async function publish(value){await command.set(key,JSON.stringify(value),{PX:25000});await command.publish(liveChannel,JSON.stringify(value));}
  async function until(predicate){for(let i=0;i<100;i++){if(predicate())return;await delay(10);}assert.fail('Missing shared index state');}
  try{
    hub1=await loadLiveRouteIndex(command,sub1,i1);
    await publish(base);await until(()=>i1.get(id)?.revision===base.revision);
    hub2=await loadLiveRouteIndex(command,sub2,i2);
    assert.equal(i2.get(id)?.revision,base.revision,'cold start reads existing hot snapshot');
    const next={...base,revision:'9007199254740995'};
    await publish(next);
    await until(()=>i1.get(id)?.revision===next.revision&&i2.get(id)?.revision===next.revision);
    await command.publish(liveChannel,JSON.stringify(base));
    await delay(50);assert.equal(i1.get(id)?.revision,next.revision);assert.equal(i2.get(id)?.revision,next.revision);
    await command.del(key);await hub1.rebuild();
    assert.equal(i1.get(id),null,'cold rebuild must remove a key that disappeared');
    assert.ok(hub1.isReady());assert.ok(hub2.isReady());
  }finally{
    await command.del(key);await hub1?.close().catch(()=>{});await hub2?.close().catch(()=>{});
    await Promise.allSettled([sub1.quit(),sub2.quit(),command.quit()]);
  }
});


test('one canonical assigned route transitions from outbound to unresolved to confirmed inbound',()=>{
  const index=new LiveRouteIndex(()=>start);
  const canonical='d5010000-0000-4000-8000-000000000001';
  let outbound=0,inbound=0;
  index.subscribe(route,()=>outbound++);
  index.subscribe(other,()=>inbound++);
  index.apply(row(1,100,{routeId:canonical}));
  assert.equal(index.candidates(route,center).length,1);
  assert.equal(index.candidates(other,center).length,0);
  const unknown=row(1,100,{routeId:canonical,directionId:null,routeCompliance:'UNKNOWN',commuterEligible:false,revision:'9007199254740995'});
  assert.equal(index.apply(unknown),true);
  assert.equal(index.get(id(1)).directionId,null,'permitted private reads retain unresolved fresh GPS');
  assert.equal(index.get(id(1)).routeId,canonical);
  assert.equal(index.candidates(route,center).length,0);
  assert.equal(index.candidates(other,center).length,0);
  assert.equal(index.apply(row(1,100,{routeId:'not-a-uuid',revision:'9007199254740997'})),false);
  assert.equal(index.apply(row(1,100,{routeId:canonical,directionId:other,revision:'9007199254740996'})),true);
  assert.equal(index.candidates(other,center).length,1);
  assert.equal(index.candidates(route,center).length,0);
  assert.equal(index.apply(row(1,100,{routeId:canonical})),false,'out-of-order outbound packets cannot resurrect');
  assert.equal(outbound,2);
  assert.equal(inbound,1);
  // Even if an invalid packet says eligible, no canonical assignment means no public direction.
  assert.equal(index.apply(row(1,100,{routeId:null,directionId:other,revision:'9007199254740997'})),true);
  assert.equal(index.candidates(other,center).length,0);
});

function fixtureConnections({failScan=0,failSubscribe=0,scanDelay=0}={}){
  const command=Object.assign(new EventEmitter(),{isReady:true});
  const subscriber=Object.assign(new EventEmitter(),{isReady:true});
  const stats={scans:0,active:0,maxConcurrent:0,subscriptions:0};
  const records=new Map([[id(1),row(1,100)]]);
  command.scanIterator=async function*(){
    stats.scans++;stats.active++;stats.maxConcurrent=Math.max(stats.maxConcurrent,stats.active);
    try{if(scanDelay)await pause(scanDelay);if(failScan-->0)throw Error('scan_temporarily_failed');yield [...records.keys()];}
    finally{stats.active--;}
  };
  command.get=async key=>JSON.stringify(records.get(key));
  subscriber.subscribe=async()=>{stats.subscriptions++;if(failSubscribe-->0)throw Error('subscribe_temporarily_failed');};
  subscriber.unsubscribe=async()=>{};
  return {command,subscriber,records,stats};
}

test('cold Redis scan failure fails closed then retries without a new socket event or per-viewer scan',async()=>{
  const {command,subscriber,stats}=fixtureConnections({failScan:1});
  const index=new LiveRouteIndex(()=>start);
  const hub=await loadLiveRouteIndex(command,subscriber,index,{retryBaseMs:5,retryMaxMs:20});
  try{
    assert.equal(hub.isReady(),false);assert.equal(index.get(id(1)),null);
    const pending=Array.from({length:40},()=>hub.waitReady());
    await Promise.race([Promise.all(pending),pause(500).then(()=>assert.fail('Shared index did not recover'))]);
    assert.equal(hub.isReady(),true);assert.equal(index.get(id(1)).jeepneyId,id(1));
    assert.equal(stats.scans,2);assert.equal(stats.maxConcurrent,1);
  }finally{await hub.close();}
});

test('initial subscriber failure recovers through bounded retry and shutdown cancels future work',async()=>{
  const {command,subscriber,stats}=fixtureConnections({failSubscribe:1});
  const index=new LiveRouteIndex(()=>start);
  const hub=await loadLiveRouteIndex(command,subscriber,index,{retryBaseMs:5,retryMaxMs:20});
  try{
    assert.equal(hub.isReady(),false);assert.equal(index.get(id(1)),null);
    await Promise.race([hub.waitReady(),pause(500).then(()=>assert.fail('Subscriber did not recover'))]);
    assert.equal(stats.subscriptions,2);assert.equal(stats.scans,1);assert.ok(hub.isReady());
    command.emit('error',new Error('connection interrupted'));
    assert.equal(hub.isReady(),false);assert.equal(index.get(id(1)),null);
  }finally{await hub.close();}
  const scans=stats.scans;await pause(40);assert.equal(stats.scans,scans);
});

test('simultaneous socket reconnect and repeated recovery requests share a single scan; disconnect invalidates delayed scan',async()=>{
  const {command,subscriber,stats,records}=fixtureConnections({scanDelay:20});
  const index=new LiveRouteIndex(()=>start);
  const hub=await loadLiveRouteIndex(command,subscriber,index,{retryBaseMs:5,retryMaxMs:20});
  try{
    assert.ok(hub.isReady());
    command.isReady=false;command.emit('reconnecting');assert.equal(index.get(id(1)),null);
    command.isReady=true;command.emit('ready');subscriber.emit('ready');
    const first=hub.rebuild();
    assert.equal(hub.rebuild(),first);
    await pause(4);
    command.isReady=false;command.emit('reconnecting');
    records.clear();records.set(id(2),row(2,200));
    command.isReady=true;command.emit('ready');subscriber.emit('ready');
    await Promise.race([hub.waitReady(),pause(500).then(()=>assert.fail('Reconnect did not recover'))]);
    assert.equal(stats.maxConcurrent,1);assert.ok(hub.isReady());assert.equal(index.get(id(1)),null);
    assert.equal(index.get(id(2)).jeepneyId,id(2));
  }finally{await hub.close();}
});

test('actual Redis: killed socket recovers current records and live subscription', {skip:!redisUrl,timeout:12000},async()=>{
  const {createClient}=await import('redis');
  const {randomUUID}=await import('node:crypto');
  const publisher=createClient({url:redisUrl}),command=createClient({url:redisUrl,socket:{reconnectStrategy:()=>100}}),subscriber=command.duplicate();
  for(const client of [publisher,command,subscriber])client.on('error',()=>{});
  await Promise.all([publisher.connect(),command.connect(),subscriber.connect()]);
  const vehicle=randomUUID(),key='valryde:tracking:v1:vehicle:{'+vehicle+'}:latest';
  const now=Date.now(),point={...row(1,100).position,fixTime:new Date(now).toISOString()};
  const initial={...row(1,100),jeepneyId:vehicle,position:point,availableUntil:new Date(now+30000).toISOString()};
  const index=new LiveRouteIndex();let hub;
  async function until(predicate){for(let i=0;i<500;i++){if(predicate())return;await pause(10);}assert.fail('Redis reconnect did not recover');}
  try{
    await publisher.set(key,JSON.stringify(initial),{EX:30});
    const handle=await subscriber.sendCommand(['CLIENT','ID']);
    hub=await loadLiveRouteIndex(command,subscriber,index,{retryBaseMs:10,retryMaxMs:100});
    assert.ok(hub.isReady());assert.equal(index.get(vehicle)?.revision,initial.revision);
    let invalidated=false;subscriber.once('reconnecting',()=>{invalidated=true;assert.equal(hub.isReady(),false);assert.equal(index.get(vehicle),null);});
    await publisher.sendCommand(['CLIENT','KILL','ID',String(handle)]);
    await until(()=>invalidated);
    const recovered={...initial,revision:'9007199254740995'};
    await publisher.set(key,JSON.stringify(recovered),{EX:30});
    await until(()=>hub.isReady()&&index.get(vehicle)?.revision===recovered.revision);
    const live={...recovered,revision:'9007199254740996'};
    await publisher.set(key,JSON.stringify(live),{EX:30});
    await publisher.publish('valryde:tracking:v1:updates',JSON.stringify(live));
    await until(()=>index.get(vehicle)?.revision===live.revision);
  }finally{
    await hub?.close().catch(()=>{});await publisher.del(key);
    await Promise.allSettled([publisher.quit(),command.quit(),subscriber.quit()]);
  }
});
