import assert from 'node:assert/strict';
import {test} from 'node:test';
import {adaptiveFromAuthorized,captureAuthorizedProjection} from './adaptive-source.mjs';
const instant=Date.parse('2026-12-22T00:00:00Z');
const iso=n=>new Date(instant+n).toISOString();
const old={jeepneyId:'id',directionId:'route',position:{latitude:10.26,longitude:123.86,heading:45,fixTime:iso(0)},
  availableUntil:iso(10000),routeCompliance:'ON_ROUTE'};
const shadow={...old,writerFence:'10',contextVersion:'2',commuterEligible:true};
const snapshot={availability:'AVAILABLE',snapshotAt:iso(0),vehicles:[old]};
test('hot source only overlays same authorized fence/context and cannot extend lease',()=>{
  let record=shadow;const index={get:id=>id==='id'?record:null};
  const source=captureAuthorizedProjection(snapshot,index);
  assert.equal(source.authorized.size,1);
  record={...shadow,position:{...shadow.position,latitude:10.261,fixTime:iso(1000)},availableUntil:iso(31000)};
  const actual=adaptiveFromAuthorized(source,index,true,instant+1000).vehicles[0];
  assert.equal(actual.position.latitude,10.261);assert.equal(actual.availableUntil,iso(10000));
  record={...record,contextVersion:'3'};assert.equal(adaptiveFromAuthorized(source,index,true,instant+1000).vehicles.length,0);
  record=shadow;assert.equal(adaptiveFromAuthorized(source,index,true,instant+10001).vehicles.length,0);
  assert.equal(adaptiveFromAuthorized(source,index,false,instant+1000).availability,'UNAVAILABLE');
});
test('unmatched, foreign or newer unauthorized vehicle never enters via shadow projection',()=>{
  const index={get:()=>({...shadow,position:{...shadow.position,latitude:11}})};
  assert.equal(captureAuthorizedProjection(snapshot,index).authorized.size,0);
  assert.equal(adaptiveFromAuthorized(captureAuthorizedProjection(snapshot,index),index,true,instant).vehicles.length,0);
});


test('canonical route and positive observed direction are rechecked on every hot fix',()=>{
  const routeId='a5000000-0000-4000-8000-000000000001';
  const current={...shadow,routeId};
  let record=current;
  const index={get:()=>record};
  const authorized={...snapshot,vehicles:[{...old,routeId}]};
  const source=captureAuthorizedProjection(authorized,index);
  assert.equal(source.authorized.size,1);
  for(const changed of [
    {...current,directionId:null,routeCompliance:'UNKNOWN',commuterEligible:false},
    {...current,directionId:'return'},
    {...current,commuterEligible:false},
    {...current,routeId:null},
    {...current,routeId:'a5000000-0000-4000-8000-000000000002'},
    {...current,contextVersion:'3'},
    {...current,writerFence:'11'},
  ]){
    record=changed;
    assert.equal(adaptiveFromAuthorized(source,index,true,instant).vehicles.length,0);
  }
  record=shadow; // legacy private packet without canonical route cannot match new REST
  assert.equal(captureAuthorizedProjection(authorized,index).authorized.size,0);
  record={...current,directionId:null,routeCompliance:'UNKNOWN',commuterEligible:false};
  assert.equal(captureAuthorizedProjection({...snapshot,vehicles:[{...old,directionId:null,routeCompliance:'UNKNOWN'}]},index).authorized.size,0);
});

test('route-wide reauthorization race retains prior confirmed fence/context only when REST still explicitly includes vehicle',()=>{
  const routeId='d5010000-0000-4000-8000-000000000001',jeepneyId='d6000000-0000-4000-8000-000000000001',directionId='d5000000-0000-4000-8000-000000000001';
  const now=Date.now(),iso=n=>new Date(now+n).toISOString();
  const row={jeepneyId,routeId,directionId,routeCompliance:'ON_ROUTE',availableUntil:iso(20000),position:{latitude:10,longitude:123,heading:0,fixTime:iso(-2000)}};
  const snapshot={scope:{kind:'route',id:routeId},availability:'AVAILABLE',snapshotAt:iso(0),vehicles:[row]};
  let hot={...row,writerFence:'1',contextVersion:'1',commuterEligible:true};
  const index={get:()=>hot};
  const previous=captureAuthorizedProjection(snapshot,index);
  hot={...hot,position:{...hot.position,latitude:10.01,fixTime:iso(-1000)},availableUntil:iso(25000)};
  const raced=captureAuthorizedProjection({...snapshot,vehicles:[{...row,availableUntil:iso(15000)}]},index,previous);
  assert.equal(adaptiveFromAuthorized(raced,index,true,now,snapshot.scope).vehicles[0].position.latitude,10.01);
  assert.equal(adaptiveFromAuthorized(raced,index,true,now,snapshot.scope).vehicles[0].availableUntil,iso(15000));
  assert.equal(captureAuthorizedProjection(snapshot,index).authorized.size,0);
  assert.equal(captureAuthorizedProjection({...snapshot,vehicles:[]},index,previous).authorized.size,0);
  hot={...hot,contextVersion:'2'};
  assert.equal(captureAuthorizedProjection(snapshot,index,previous).authorized.size,0);
});
