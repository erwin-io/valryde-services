import {test} from 'node:test';
import assert from 'node:assert/strict';
import {scenarios,origin,destination,distance,roadAt,roadLength} from './scenarios.mjs';
test('fixture has plausible route, exact radial offsets, and unique cases',()=>{
 assert.ok(roadLength>4000&&roadLength<12000);
 assert.ok(distance(roadAt(0),origin)<0.01);
 for(const m of [0,2499,2501,2999,3001,4999,5001])assert.ok(Math.abs(distance(origin,destination(origin,m,195))-m)<0.01);
 assert.equal(new Set(scenarios.map(x=>x.id)).size,scenarios.length);
 assert.equal(scenarios.length,23);
});
for(const {id,steps} of scenarios)test('fixture: '+id,()=>{
 let previous=-1;const seen=new Set();
 for(const {seconds,center,vehicles,expect} of steps){
  assert.ok(seconds>previous);previous=seconds;assert.ok(Number.isFinite(center.latitude)&&Number.isFinite(center.longitude));
  const ids=vehicles.map(v=>v.id);assert.equal(ids.length,new Set(ids).size);for(const id of ids)seen.add(id);
  const expected=[...expect.live,...expect.estimated,...expect.hidden];assert.equal(expected.length,new Set(expected).size);
  for(const id of expected)assert.ok(seen.has(id));
 }
});
