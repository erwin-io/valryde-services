import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { latLngToCell } from 'h3-js';
import { WebSocket } from 'ws';
import { createGateway } from './gateway.mjs';
import { LiveRouteIndex } from './live-index.mjs';

const origin='https://valryde.example.test', token='fixture-commuter-direction-transition';
const mainRoute='a5000000-0000-4000-8000-000000000001';
const outbound='a5010000-0000-4000-8000-000000000001', inbound='a5010000-0000-4000-8000-000000000002';
const jeepneyId='a5020000-0000-4000-8000-000000000001';
const center={latitude:10.32,longitude:123.9};

test('actual delta sockets lose an unresolved outbound fix and require new inbound REST authorization', {timeout:6000}, async()=>{
  const index=new LiveRouteIndex();
  let revision=0, allowInbound=false;
  const now=()=>new Date().toISOString();
  function publish(directionId,extra={}){
    const fixTime=now(), position={...center,heading:45,fixTime};
    assert.equal(index.apply({schemaVersion:1,jeepneyId,routeId:mainRoute,directionId,writerFence:'1',
      contextVersion:'1',revision:String(++revision),trackerStatus:'ONLINE',
      commuterEligible:directionId!==null,routeCompliance:directionId?'ON_ROUTE':'UNKNOWN',
      position,cell:latLngToCell(center.latitude,center.longitude,7),
      availableUntil:new Date(Date.parse(fixTime)+25000).toISOString(),...extra}),true);
  }
  publish(outbound);
  const server=createGateway({origins:new Set([origin]),authorize:async()=>null,readRevision:async()=>0,
    scopePollMs:30,sessionMs:5000,adaptiveCoalesceMs:5,liveIndex:index,liveReady:()=>true,
    readScope:async(scope,bearer)=>{
      assert.equal(bearer,token);
      const rows=(scope.id===inbound&&!allowInbound)?[]:index.candidates(scope.id,scope.center);
      const vehicles=rows.map(({jeepneyId,routeId,directionId,routeCompliance,availableUntil,position})=>
        ({jeepneyId,routeId,directionId,routeCompliance,availableUntil,position}));
      return {digest:'fixture',snapshot:{schemaVersion:1,scope:{kind:scope.kind,id:scope.id},availability:'AVAILABLE',snapshotAt:now(),vehicles}};
    }});
  const sockets=[];
  async function connect(id){
    const socket=new WebSocket('ws://127.0.0.1:'+server.address().port+'/api/ws',{origin});
    const messages=[];sockets.push(socket);
    socket.on('message',data=>messages.push(JSON.parse(data)));
    await once(socket,'open');
    socket.send(JSON.stringify({type:'authenticate',token,scope:{kind:'route-direction',id,center},capabilities:['tracking-delta-v1']}));
    return messages;
  }
  async function wait(messages,predicate){
    for(let i=0;i<160;i++){
      const result=messages.find(predicate);if(result)return result;
      await delay(10);
    }
    assert.fail('Expected scoped tracking frame not received');
  }
  const added=(messages)=>messages.some(m=>(m.vehicles??m.positions??[]).some(v=>v.jeepneyId===jeepneyId));
  try{
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const a=await connect(outbound),b=await connect(inbound);
    const first=await wait(a,m=>m.type==='tracking-snapshot'&&m.vehicles.length===1);
    assert.equal(first.vehicles[0].directionId,outbound);
    assert.equal(first.vehicles[0].routeId,undefined,'private route identity is not added to public WS payload');
    await wait(b,m=>m.type==='tracking-snapshot'&&m.vehicles.length===0);
    publish(null);
    await wait(a,m=>m.type==='tracking-delta'&&m.removedVehicleIds.includes(jeepneyId));
    assert.equal(added(b),false);
    publish(null,{routeCompliance:'OFF_ROUTE',distanceM:925});
    await delay(80);
    assert.equal(added(b),false,'route-wide off-route fix cannot enter a direction');
    publish(inbound);
    await delay(150); // several REST polls still deny inbound visibility
    assert.equal(added(b),false,'Redis direction match cannot grant new authorization on its own');
    const aAfterRemoval=a.length;
    allowInbound=true;
    const arrived=await wait(b,m=>m.type==='tracking-delta'&&m.positions.some(v=>v.jeepneyId===jeepneyId));
    assert.equal(arrived.positions[0].directionId,inbound);
    assert.equal(arrived.positions[0].routeId,undefined);
    assert.equal(added(a.slice(aAfterRemoval)),false,'opposite-direction socket must not regain vehicle');
    // A canonical-route/fence/context cutover invalidates even an unchanged observed direction.
    allowInbound=false;
    publish(inbound,{routeId:'a5000000-0000-4000-8000-000000000099',contextVersion:'2'});
    await wait(b,m=>m.type==='tracking-delta'&&m.removedVehicleIds.includes(jeepneyId));
  }finally{
    for(const socket of sockets)socket.terminate();
    await new Promise(resolve=>server.close(resolve));
  }
});
