import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {WebSocket} from 'ws';
import {latLngToCell} from 'h3-js';
import {createGateway} from './gateway.mjs';
import {LiveRouteIndex} from './live-index.mjs';
const scope={kind:'route-direction',id:'d5000000-0000-4000-8000-000000000001',center:{latitude:10.32,longitude:123.9}};
const jeepney='d6000000-0000-4000-8000-000000000001';
const origin='https://valryde.example.test';
test('one private update is fanned out to two authorized sockets without a per-fix REST read', {timeout:5000},async()=>{
  const now=Date.now(), point={latitude:10.321,longitude:123.901,heading:45,fixTime:new Date(now).toISOString()};
  const record={schemaVersion:1,jeepneyId:jeepney,directionId:scope.id,routeCompliance:'ON_ROUTE',trackerStatus:'ONLINE',commuterEligible:true,
    writerFence:'1',contextVersion:'1',revision:'1',position:point,cell:latLngToCell(point.latitude,point.longitude,7),
    availableUntil:new Date(now+30000).toISOString()};
  const index=new LiveRouteIndex();index.apply(record);
  const fixture={schemaVersion:1,scope:{kind:scope.kind,id:scope.id},snapshotAt:new Date(now).toISOString(),availability:'AVAILABLE',
    vehicles:[{jeepneyId:jeepney,directionId:scope.id,routeCompliance:'ON_ROUTE',position:point,availableUntil:new Date(now+15000).toISOString()}]};
  let reads=0,ready=true;
  const server=createGateway({origins:new Set([origin]),authorize:async()=>null,readRevision:async()=>0,scopePollMs:8000,sessionMs:10000,
    readScope:async(s,t)=>{reads++;return t.startsWith('fixture-')?{snapshot:fixture}:null;},liveIndex:index,liveReady:()=>ready});
  const sockets=[],messages=[];
  try{
    server.listen(0,'127.0.0.1');await once(server,'listening');
    for(let i=0;i<2;i++){
      const socket=new WebSocket('ws://127.0.0.1:'+server.address().port+'/api/ws',{origin});
      sockets.push(socket);messages.push([]);socket.on('message',m=>messages[i].push(JSON.parse(m)));
      await once(socket,'open');socket.send(JSON.stringify({type:'authenticate',token:'fixture-commuter-token.v1',scope}));
    }
    async function check(predicate){for(let i=0;i<100;i++){if(messages.every(a=>a.some(predicate)))return;await delay(10);}assert.fail('Missing fanout');}
    await check(m=>m.vehicles?.[0]?.tier==='live');
    assert.equal(reads,2);
    const next={...point,latitude:10.322,fixTime:new Date().toISOString()};
    index.apply({...record,revision:'2',position:next,cell:latLngToCell(next.latitude,next.longitude,7)});
    await check(m=>m.vehicles?.[0]?.position.latitude===next.latitude);
    assert.equal(reads,2,'Redis event did not invoke per-client REST');
    ready=false;index.reset();
    await check(m=>m.availability==='UNAVAILABLE'&&m.vehicles?.length===0);
  }finally{sockets.forEach(s=>s.terminate());await new Promise(done=>server.close(done));}
});

test('hot-only changes invalidate Admin and the entitled fleet, never foreign fleet', {timeout:4000}, async()=>{
  const now=Date.now();
  const groupA={kind:'fleet-group',id:'d7000000-0000-4000-8000-000000000001'};
  const groupB={kind:'fleet-group',id:'d7000000-0000-4000-8000-000000000002'};
  const foreign='d6000000-0000-4000-8000-000000000099';
  const point={latitude:10.32,longitude:123.9,heading:45,fixTime:new Date(now).toISOString()};
  const makeVehicle=id=>({jeepneyId:id,directionId:scope.id,routeCompliance:'OFF_ROUTE',position:point,availableUntil:new Date(now+10000).toISOString()});
  const index=new LiveRouteIndex();
  const server=createGateway({origins:new Set([origin]),authorize:async token=>token==='fixture-admin-token.v1'?'push':null,
    readRevision:async()=>0,scopePollMs:8000,sessionMs:10000,liveIndex:index,liveReady:()=>true,
    readScope:async(s,t)=>({digest:'scope-'+s.id,snapshot:{scope:s,vehicles:[makeVehicle(s.id===groupA.id?jeepney:foreign)]}})});
  const sockets=[],frames=[];
  try{
    server.listen(0,'127.0.0.1');await once(server,'listening');
    async function connect(token,selected){
      const socket=new WebSocket('ws://127.0.0.1:'+server.address().port+'/api/ws',{origin});
      sockets.push(socket);const list=[];frames.push(list);socket.on('message',m=>list.push(JSON.parse(m)));
      await once(socket,'open');const first=once(socket,'message');
      socket.send(JSON.stringify({type:'authenticate',token,...(selected?{scope:selected}:{})}));
      await first;
    }
    await connect('fixture-admin-token.v1');
    await connect('fixture-driver-token.v1',groupA);
    await connect('fixture-other-driver.v1',groupB);
    index.apply({schemaVersion:1,jeepneyId:jeepney,directionId:scope.id,writerFence:'1',revision:'2',
      contextVersion:'1',trackerStatus:'ONLINE',routeCompliance:'OFF_ROUTE',commuterEligible:false,
      availableUntil:new Date(now+30000).toISOString(),position:point,cell:latLngToCell(point.latitude,point.longitude,7)});
    for(let i=0;i<100&&!frames.slice(0,2).every(f=>f.some(m=>m.type==='tracking-changed'));i++)await delay(10);
    assert.ok(frames[0].some(m=>m.type==='tracking-changed'));
    assert.ok(frames[1].some(m=>m.type==='tracking-changed'));
    assert.equal(frames[2].length,1,'foreign fleet received no change signal');
    assert.deepEqual(frames[1].at(-1),{type:'tracking-changed',schemaVersion:1});
  }finally{sockets.forEach(s=>s.terminate());await new Promise(done=>server.close(done));}
});

test('burst of fix updates emits one coalesced latest snapshot instead of one per fix', {timeout:4000},async()=>{
  const start=Date.now(), index=new LiveRouteIndex(), point={latitude:10.321,longitude:123.901,heading:45,fixTime:new Date(start).toISOString()};
  const record={schemaVersion:1,jeepneyId:jeepney,directionId:scope.id,routeCompliance:'ON_ROUTE',trackerStatus:'ONLINE',
    commuterEligible:true,writerFence:'1',contextVersion:'1',revision:'1',position:point,
    cell:latLngToCell(point.latitude,point.longitude,7),availableUntil:new Date(start+30000).toISOString()};
  index.apply(record);
  const snapshot={schemaVersion:1,scope:{kind:scope.kind,id:scope.id},snapshotAt:new Date(start).toISOString(),availability:'AVAILABLE',
    vehicles:[{jeepneyId:jeepney,directionId:scope.id,routeCompliance:'ON_ROUTE',position:point,availableUntil:new Date(start+15000).toISOString()}]};
  const server=createGateway({origins:new Set([origin]),authorize:async()=>null,readRevision:async()=>0,
    scopePollMs:8000,scopeConcurrency:2,liveIndex:index,liveReady:()=>true,adaptiveCoalesceMs:100,
    readScope:async()=>({snapshot})});
  let socket;const frames=[];
  try{
    server.listen(0,'127.0.0.1');await once(server,'listening');
    socket=new WebSocket('ws://127.0.0.1:'+server.address().port+'/api/ws',{origin});
    socket.on('message',m=>frames.push(JSON.parse(m)));
    await once(socket,'open');
    socket.send(JSON.stringify({type:'authenticate',token:'fixture-commuter-token.v1',scope}));
    for(let n=0;n<100&&frames.filter(f=>f.type==='tracking-snapshot').length===0;n++)await delay(10);
    assert.equal(frames.filter(f=>f.type==='tracking-snapshot').length,1);
    let last;
    for(let n=2;n<=101;n++){
      last={...point,latitude:10.321+n/1000000,fixTime:new Date().toISOString()};
      index.apply({...record,revision:String(n),position:last,cell:latLngToCell(last.latitude,last.longitude,7)});
    }
    await delay(200);
    const snapshots=frames.filter(f=>f.type==='tracking-snapshot');
    assert.equal(snapshots.length,2);
    assert.equal(snapshots.at(-1).vehicles[0].position.latitude,last.latitude);
  }finally{socket?.terminate();await new Promise(done=>server.close(done));}
});

test('negotiated sparse fanout preserves legacy frames, center baseline, and outage removals', {timeout:5000},async()=>{
  const now=Date.now(), point={latitude:10.321,longitude:123.901,heading:45,fixTime:new Date(now).toISOString()};
  const second='d6000000-0000-4000-8000-000000000002';
  const record=id=>({schemaVersion:1,jeepneyId:id,directionId:scope.id,routeCompliance:'ON_ROUTE',trackerStatus:'ONLINE',commuterEligible:true,
    writerFence:'1',contextVersion:'1',revision:'1',position:point,cell:latLngToCell(point.latitude,point.longitude,7),
    availableUntil:new Date(now+30000).toISOString()});
  const index=new LiveRouteIndex(); index.apply(record(jeepney)); index.apply(record(second));
  const fixture={schemaVersion:1,scope:{kind:scope.kind,id:scope.id},snapshotAt:new Date(now).toISOString(),availability:'AVAILABLE',
    vehicles:[jeepney,second].map(jeepneyId=>({jeepneyId,directionId:scope.id,routeCompliance:'ON_ROUTE',position:point,
      availableUntil:new Date(now+15000).toISOString()}))};
  let ready=true;
  const server=createGateway({origins:new Set([origin]),authorize:async()=>null,readRevision:async()=>0,scopePollMs:8000,
    sessionMs:10000,readScope:async()=>({snapshot:fixture}),liveIndex:index,liveReady:()=>ready,adaptiveCoalesceMs:80});
  const sockets=[],frames=[];
  async function frame(i, predicate) {
    for(let n=0;n<100;n++){const found=frames[i].find(predicate);if(found)return found;await delay(10);}
    assert.fail('Expected frame missing');
  }
  try{
    server.listen(0,'127.0.0.1');await once(server,'listening');
    for(let i=0;i<2;i++){
      const socket=new WebSocket('ws://127.0.0.1:'+server.address().port+'/api/ws',{origin});
      sockets.push(socket);frames.push([]);socket.on('message',m=>frames[i].push(JSON.parse(m)));
      await once(socket,'open');
      socket.send(JSON.stringify({type:'authenticate',token:'fixture-commuter-token.v1',scope,
        ...(i===0?{capabilities:['tracking-delta-v1']}:{})}));
    }
    const first=await frame(0,m=>m.type==='tracking-snapshot');
    assert.equal(first.sequence,0); assert.equal(first.delivery,'delta-v1'); assert.equal(first.vehicles.length,2);
    assert.equal((await frame(1,m=>m.type==='tracking-snapshot')).delivery,undefined);
    const next={...point,latitude:10.322,fixTime:new Date().toISOString()};
    index.apply({...record(jeepney),revision:'2',position:next,cell:latLngToCell(next.latitude,next.longitude,7)});
    const delta=await frame(0,m=>m.type==='tracking-delta');
    assert.equal(delta.sequence,1);assert.equal(delta.positions.length,1);assert.equal(delta.positions[0].jeepneyId,jeepney);
    assert.deepEqual(delta.removedVehicleIds,[]);
    assert.equal((await frame(1,m=>m.vehicles?.some(v=>v.position.latitude===next.latitude))).vehicles.length,2);
    sockets[0].send(JSON.stringify({type:'update-center',center:{latitude:10.4,longitude:123.9}}));
    const baseline=await frame(0,m=>m.type==='tracking-snapshot'&&m.centerVersion===1);
    assert.equal(baseline.sequence,0);assert.equal(baseline.vehicles.length,0);
    ready=false;index.reset();
    const outage=await frame(0,m=>m.type==='tracking-delta'&&m.availability==='UNAVAILABLE');
    assert.equal(outage.centerVersion,1);assert.equal(outage.sequence,1);
    assert.deepEqual((await frame(1,m=>m.availability==='UNAVAILABLE')).vehicles,[]);
    // Neither production behavior nor privacy gates are opt-out via capability fields.
    const forged=new WebSocket('ws://127.0.0.1:'+server.address().port+'/api/ws',{origin});
    sockets.push(forged);await once(forged,'open');const closed=once(forged,'close');
    forged.send(JSON.stringify({type:'authenticate',token:'fixture-commuter-token.v1',scope,capabilities:['anything-else']}));
    assert.equal((await closed)[0],1008);
  }finally{sockets.forEach(s=>s.terminate());await new Promise(done=>server.close(done));}
});
