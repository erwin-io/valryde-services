import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDeltaEncoder } from './tracking-delta.mjs';
const scope={kind:'route-direction',id:'synthetic'};
const row=(jeepneyId, latitude=10)=>({jeepneyId, position:{latitude,longitude:123},tier:'live'});
const snap=(vehicles, centerVersion=0, availability='AVAILABLE')=>({type:'tracking-snapshot',schemaVersion:1,scope,
  centerVersion,snapshotAt:'2026-01-01T00:00:00.000Z',availability,vehicles});
test('negotiated wire uses sparse changes, removals and sequence; center has fresh baseline',()=>{
  const encode=createDeltaEncoder();
  const first=encode(snap([row('A'),row('B')]));
  assert.equal(first.delivery,'delta-v1'); assert.equal(first.sequence,0);
  assert.equal(encode(snap([row('A'),row('B')])),null);
  const update=encode(snap([row('A',11),row('B')]));
  assert.deepEqual(update.positions,[row('A',11)]);
  assert.deepEqual(update.removedVehicleIds,[]);
  assert.equal(update.sequence,1);
  const removed=encode(snap([row('B')]));
  assert.deepEqual(removed.positions,[]); assert.deepEqual(removed.removedVehicleIds,['A']); assert.equal(removed.sequence,2);
  const unavailable=encode(snap([],0,'UNAVAILABLE'));
  assert.equal(unavailable.availability,'UNAVAILABLE'); assert.deepEqual(unavailable.removedVehicleIds,['B']);
  assert.equal(unavailable.sequence,3);
  const rebuilt=encode(snap([row('B')],1));
  assert.equal(rebuilt.type,'tracking-snapshot'); assert.equal(rebuilt.sequence,0);
});
test('privacy is scoped to each independent encoder; tier changes delivered',()=>{
  const a=createDeltaEncoder(),b=createDeltaEncoder();
  a(snap([row('A')])); b(snap([row('B')]));
  const estimated={...row('A'),tier:'estimated'};
  assert.deepEqual(a(snap([estimated])).positions,[estimated]);
  assert.equal(b(snap([row('B')])),null);
});
test('registered metadata-only updates survive negotiated delta encoding',()=>{
  const encode=createDeltaEncoder();
  const registered={...row('A'),plateNo:'ABC 1234',colorHex:'#11AABB'};
  assert.equal(encode(snap([registered])).vehicles[0].plateNo,'ABC 1234');
  const changed={...registered,colorHex:'#22CCDD'};
  assert.deepEqual(encode(snap([changed])).positions,[changed]);
  assert.equal(encode(snap([changed])),null);
});
test('steady 50-vehicle scope sends dramatically fewer bytes when one changes',()=>{
  const encode=createDeltaEncoder();
  const rows=Array.from({length:50},(_,i)=>row(String(i)));
  encode(snap(rows));
  const next=snap(rows.map((r,i)=>i===0?row('0',11):r));
  const delta=encode(next);
  assert.ok(JSON.stringify(delta).length < JSON.stringify(next).length/8);
});
