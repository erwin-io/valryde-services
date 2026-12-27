import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { latLngToCell } from 'h3-js';
import { WebSocket } from 'ws';
import { createGateway } from './gateway.mjs';
import { LiveRouteIndex } from './live-index.mjs';

const origin='https://localhost', token='fixture-native-route-token';
const routeId='a7000000-0000-4000-8000-000000000001';
const directionId='a7010000-0000-4000-8000-000000000001';
const foreign='a7010000-0000-4000-8000-000000000002';
const jeepneyId='a7020000-0000-4000-8000-000000000001';
test('native-origin selected direction receives measured sparse fixes without a center or per-fix REST; off-route and revocation fail closed',{timeout:6000},async()=>{
 const index=new LiveRouteIndex(), sockets=[];
 let revision=0, reads=0, revoked=false;
 const now=()=>new Date().toISOString();
 function publish(longitude, overrides={}){
  const fixTime=now(),position={latitude:10.32,longitude,heading:90,fixTime};
  assert.equal(index.apply({schemaVersion:1,jeepneyId,routeId,directionId,writerFence:'1',contextVersion:'1',revision:String(++revision),trackerStatus:'ONLINE',
   commuterEligible:true,routeCompliance:'ON_ROUTE',position,cell:latLngToCell(position.latitude,position.longitude,7),
   availableUntil:new Date(Date.parse(fixTime)+25_000).toISOString(),...overrides}),true);
 }
 publish(123.90);
 const server=createGateway({origins:new Set([origin]),authorize:async()=>null,readRevision:async()=>0,
  scopePollMs:850,sessionMs:5000,adaptiveCoalesceMs:5,liveIndex:index,liveReady:()=>true,
  readScope:async(scope,bearer)=>{
   assert.equal(bearer,token);assert.equal(scope.center,undefined);reads++;
   if(revoked)return null;
   const current=index.get(jeepneyId);
   const vehicles=current?.directionId===scope.id&&current.commuterEligible?[{jeepneyId,routeId,directionId:scope.id,
     routeCompliance:'ON_ROUTE',availableUntil:current.availableUntil,position:current.position}]:[];
   return {digest:'fixture',snapshot:{schemaVersion:1,scope:{kind:scope.kind,id:scope.id},availability:'AVAILABLE',snapshotAt:now(),vehicles}};
  }});
 async function open(id){
  const socket=new WebSocket('ws://127.0.0.1:'+server.address().port+'/api/ws',{origin});sockets.push(socket);
  const messages=[];socket.on('message',frame=>messages.push(JSON.parse(frame)));await once(socket,'open');
  socket.send(JSON.stringify({type:'authenticate',token,scope:{kind:'route-direction',id},capabilities:['tracking-delta-v1']}));
  return {socket,messages};
 }
 async function wait(messages,predicate){ for(let i=0;i<200;i++){const row=messages.find(predicate);if(row)return row;await delay(10);}assert.fail('missing scoped frame'); }
 try {
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const a=await open(directionId),b=await open(foreign);
  const first=await wait(a.messages,m=>m.type==='tracking-snapshot'&&m.vehicles.length===1);
  assert.equal(first.vehicles[0].tier,'live');assert.equal(first.vehicles[0].distanceMeters,undefined);assert.equal(first.vehicles[0].routeId,undefined);
  await wait(b.messages,m=>m.type==='tracking-snapshot'&&m.vehicles.length===0);
  const initialReads=reads;
  publish(123.901);
  await wait(a.messages,m=>m.type==='tracking-delta'&&m.positions.some(p=>p.position.longitude===123.901));
  publish(123.902);
  const second=await wait(a.messages,m=>m.type==='tracking-delta'&&m.positions.some(p=>p.position.longitude===123.902));
  assert.equal(second.positions.length,1);assert.equal(second.centerVersion,0);assert.equal(reads,initialReads,'no API read per GPS fix');
  assert.ok(b.messages.every(m=>(m.positions??m.vehicles??[]).length===0));
  publish(123.903,{directionId:null,routeCompliance:'OFF_ROUTE',commuterEligible:false});
  await wait(a.messages,m=>m.type==='tracking-delta'&&m.removedVehicleIds.includes(jeepneyId));
  // A no-center subscription cannot turn itself into a location-sharing scope.
  const bClosed=once(b.socket,'close');
  b.socket.send(JSON.stringify({type:'update-center',center:{latitude:10.32,longitude:123.9}}));
  assert.equal((await bClosed)[0],1008);
  const aClosed=once(a.socket,'close');revoked=true;assert.equal((await aClosed)[0],1008);
 } finally { for(const socket of sockets)socket.terminate();await new Promise(resolve=>server.close(resolve)); }
});

test('route-wide scope keeps measured terminal pause and reverse direction on same socket, rejects off-route and revocation',{timeout:6000},async()=>{
 const index=new LiveRouteIndex(), sockets=[];
 let revision=0, reads=0, revoked=false;
 const now=()=>new Date().toISOString();
 function publish(longitude, overrides={},speedKph){
  const fixTime=now(),position={latitude:10.32,longitude,heading:90,fixTime,speedKph};
  assert.equal(index.apply({schemaVersion:1,jeepneyId,routeId,directionId,writerFence:'1',contextVersion:'1',revision:String(++revision),trackerStatus:'ONLINE',
   commuterEligible:true,routeCompliance:'ON_ROUTE',position,cell:latLngToCell(position.latitude,position.longitude,7),
   availableUntil:new Date(Date.parse(fixTime)+25_000).toISOString(),...overrides}),true);
 }
 publish(123.90,{},0);
 const server=createGateway({origins:new Set([origin]),authorize:async()=>null,readRevision:async()=>0,
  scopePollMs:850,sessionMs:5000,adaptiveCoalesceMs:5,liveIndex:index,liveReady:()=>true,
  readScope:async(scope,bearer)=>{
   assert.equal(bearer,token);assert.equal(scope.center,undefined);reads++;
   if(revoked)return null;
   const current=index.get(jeepneyId);
   const vehicles=current?.routeId===scope.id&&(current.commuterEligible||current.routeCorridorEligible)?[{jeepneyId,routeId,directionId:current.directionId,
     routeCompliance:current.routeCompliance,availableUntil:current.availableUntil,position:current.position}]:[];
   return {digest:'fixture',snapshot:{schemaVersion:1,scope:{kind:scope.kind,id:scope.id},availability:'AVAILABLE',snapshotAt:now(),vehicles}};
  }});
 async function open(id){
  const socket=new WebSocket('ws://127.0.0.1:'+server.address().port+'/api/ws',{origin});sockets.push(socket);
  const messages=[];socket.on('message',frame=>messages.push(JSON.parse(frame)));await once(socket,'open');
  socket.send(JSON.stringify({type:'authenticate',token,scope:{kind:'route',id},capabilities:['tracking-delta-v1']}));
  return {socket,messages};
 }
 async function wait(messages,predicate){ for(let i=0;i<200;i++){const row=messages.find(predicate);if(row)return row;await delay(10);}assert.fail('missing scoped frame'); }
 try {
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const a=await open(routeId),b=await open(foreign);
  const first=await wait(a.messages,m=>m.type==='tracking-snapshot'&&m.vehicles.length===1);
  assert.equal(first.vehicles[0].tier,'live');assert.equal(first.vehicles[0].distanceMeters,undefined);assert.equal(first.vehicles[0].routeId,routeId);assert.equal(first.vehicles[0].position.speedKph,0);
  await wait(b.messages,m=>m.type==='tracking-snapshot'&&m.vehicles.length===0);
  const initialReads=reads;
  publish(123.901,{},24.1);
  const moving=await wait(a.messages,m=>m.type==='tracking-delta'&&m.positions.some(p=>p.position.longitude===123.901));
  assert.equal(moving.positions[0].position.speedKph,24.1);
  publish(123.902,{directionId:null,commuterEligible:false,routeCorridorEligible:true,distanceM:0,routeCompliance:'UNKNOWN'},301);
  const second=await wait(a.messages,m=>m.type==='tracking-delta'&&m.positions.some(p=>p.position.longitude===123.902));
  assert.equal(second.positions[0].position.speedKph,undefined);assert.equal(second.positions[0].directionId,null);assert.equal(second.positions[0].routeCompliance,'UNKNOWN');
  publish(123.9025,{directionId:foreign});
  const reversed=await wait(a.messages,m=>m.type==='tracking-delta'&&m.positions.some(p=>p.position.longitude===123.9025));
  assert.equal(reversed.positions[0].directionId,foreign);
  assert.equal(second.positions.length,1);assert.equal(second.centerVersion,0);assert.equal(reads,initialReads,'no API read per GPS fix');
  assert.ok(b.messages.every(m=>(m.positions??m.vehicles??[]).length===0));
  publish(123.903,{directionId:null,routeCompliance:'OFF_ROUTE',commuterEligible:false});
  await wait(a.messages,m=>m.type==='tracking-delta'&&m.removedVehicleIds.includes(jeepneyId));
  // A no-center subscription cannot turn itself into a location-sharing scope.
  const bClosed=once(b.socket,'close');
  b.socket.send(JSON.stringify({type:'update-center',center:{latitude:10.32,longitude:123.9}}));
  assert.equal((await bClosed)[0],1008);
  const aClosed=once(a.socket,'close');revoked=true;assert.equal((await aClosed)[0],1008);
 } finally { for(const socket of sockets)socket.terminate();await new Promise(resolve=>server.close(resolve)); }
});
