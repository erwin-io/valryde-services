import assert from 'node:assert/strict';
import {test} from 'node:test';
import {adaptiveFromAuthorized,captureAuthorizedProjection} from './adaptive-source.mjs';
const instant=Date.parse('2026-12-22T00:00:00Z');
const iso=n=>new Date(instant+n).toISOString();
const old={jeepneyId:'id',directionId:'route',position:{latitude:10.26,longitude:123.86,heading:45,fixTime:iso(0)},
  availableUntil:iso(10000),routeCompliance:'ON_ROUTE'};
const shadow={...old,writerFence:'10',contextVersion:'2'};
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
