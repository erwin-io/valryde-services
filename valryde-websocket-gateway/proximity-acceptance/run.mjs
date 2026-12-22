import { WebSocket } from 'ws';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { scenarios, distance } from './scenarios.mjs';

export function loopback(url, protocol) {
 const u=new URL(url);
 assert.ok(protocol.includes(u.protocol) && ['127.0.0.1','localhost','[::1]'].includes(u.hostname) && !u.username && !u.password,
   'Simulator only targets explicitly isolated loopback services');
 return u;
}
export function assertSnapshot(frame,step,mapping,directionId,lastAccepted) {
 assert.equal(frame.type,'tracking-snapshot');assert.equal(frame.schemaVersion,1);
 assert.equal(frame.scope.kind,'route-direction');assert.equal(frame.scope.id,directionId);
 const byId=new Map();const reverse=new Map(Object.entries(mapping).map(([key,id])=>[id,key]));
 for(const row of frame.vehicles){
   const id=reverse.get(row.jeepneyId);assert.ok(id,'Unauthorized or unrecognized vehicle in scope');assert.ok(!byId.has(id),'Duplicate vehicle');
   assert.ok(['live','estimated'].includes(row.tier));
   assert.equal(row.directionId,directionId);
   assert.ok(!Number.isNaN(Date.parse(row.position.fixTime)));
   assert.ok(Number.isFinite(row.position.latitude)&&Number.isFinite(row.position.longitude));
   byId.set(id,row);
 }
 for(const tier of ['live','estimated'])assert.deepEqual([...byId.entries()].filter(([,v])=>v.tier===tier).map(([id])=>id).sort(),[...step.expect[tier]].sort());
 for(const id of step.expect.hidden)assert.ok(!byId.has(id),'Hidden vehicle leaked');
 for(const id of step.expect.live){
   const pos=lastAccepted.get(id);assert.ok(pos,'A live marker must originate in an accepted fix');
   assert.ok(distance(pos,byId.get(id).position)<2,'Live marker must reflect accepted GPS, not an estimate');
 }
}
class Rider {
 constructor(config){this.config=config;this.queue=[];this.waiter=null;}
 async open(center){
   this.close();this.queue=[];this.error=null;this.lastSnapshot=null;this.version=0;this.sequence=null;this.rows=new Map();
   const {wsUrl,origin,token,directionId}=this.config;
   const socket=new WebSocket(loopback(wsUrl,['ws:','wss:']),{origin:loopback(origin,['http:','https:']).origin});
   this.socket=socket;
   socket.on('message',raw=>{if(socket!==this.socket)return;try{
      let f=JSON.parse(String(raw));
      if(f.type==='tracking-snapshot'||f.type==='tracking-delta'){
        if(f.centerVersion<this.version)return;
        assert.equal(f.centerVersion,this.version);
        if(f.type==='tracking-snapshot'){
          if(process.env.PROXIMITY_USE_DELTA==='yes'){assert.equal(f.delivery,'delta-v1');assert.equal(f.sequence,0);this.sequence=0;}
          this.rows=new Map(f.vehicles.map(v=>[v.jeepneyId,v]));
        }else{
          assert.equal(f.sequence,this.sequence+1);this.sequence=f.sequence;
          for(const id of f.removedVehicleIds)assert(this.rows.delete(id));
          for(const row of f.positions)this.rows.set(row.jeepneyId,row);
          f={...f,type:'tracking-snapshot',vehicles:[...this.rows.values()]};
        }
      }
      this.queue.push(f);
    }catch(e){this.error=e;}});
   socket.on('error',e=>{if(socket===this.socket)this.error=e;});
   socket.on('close',()=>{if(socket===this.socket)this.error??=new Error('WebSocket closed');});
   await new Promise((res,rej)=>{const t=setTimeout(()=>{socket.terminate();rej(new Error('WebSocket connect timeout'));},5000);
      socket.once('open',()=>{clearTimeout(t);res();});socket.once('error',e=>{clearTimeout(t);rej(e);});});
   socket.send(JSON.stringify({type:'authenticate',token,scope:{kind:'route-direction',id:directionId,center},...(process.env.PROXIMITY_USE_DELTA==='yes'?{capabilities:['tracking-delta-v1']}:{})}));
   const ready=await this.wait(f=>f.type==='ready');assert.equal(ready.mode,'push');assert.equal(ready.schemaVersion,1);
 }
 async wait(predicate, timeout=15000){
  const deadline=Date.now()+timeout;let last;
  while(Date.now()<deadline){
    if(this.error)throw this.error;
    while(this.queue.length){const f=this.queue.shift();
      if(f.type==='tracking-snapshot')this.lastSnapshot=f;
      try{if(predicate(f))return f;}catch(e){last=e;}
    }
    await delay(25);
  }
  throw new Error('No matching gateway frame before deadline',{cause:last});
 }
 close(){if(this.socket){this.socket.terminate();this.socket=null;}}
}
// The adapter is supplied by the disposable-stack integration fixture. It must seed real
// authorized synthetic vehicle mappings and a valid existing fixture access token,
// publish via the normal ingest path, NOT mock either gateway or snapshot, and control test time.
export async function run(adapter,{only}={}){
 assert.equal(adapter.environment,'disposable-loopback');
 const results=[];
 for(const scenario of scenarios.filter(s=>!only||s.id===only)){
   const cfg=await adapter.beginScenario(scenario);
   assert.ok(cfg.token && cfg.directionId && cfg.mapping);
   loopback(cfg.wsUrl,['ws:','wss:']);loopback(cfg.origin,['http:','https:']);
   const rider=new Rider(cfg);let center;const accepted=new Map();
   try{
     for(const item of scenario.steps){
       const net=item.network;
       if(net.disconnect)rider.close();
       // advance returns only fixes actually accepted by the real application, but expected
       // validity is independently asserted by test case and marker checks; do not use output
       // to determine tier expectations.
       if(net.latencyMs)await delay(net.latencyMs);
       await adapter.advance(item,cfg);
       for(const v of item.vehicles){
         const timestamp=item.seconds+(v.fixOffsetSeconds??0);
         if(Math.abs(v.latitude)<=90&&Math.abs(v.longitude)<=180&&timestamp>(accepted.get(v.id)?.timestamp??-Infinity))accepted.set(v.id,{...v,timestamp});
       }
       if(net.duplicates)for(let i=0;i<net.duplicates;i++)await adapter.advance(item,cfg,{duplicate:true});
       if(!rider.socket||!center||net.reconnect){
         await rider.open(item.center);center=item.center;
       }else if(distance(center,item.center)>0.1){
         await delay(1050);rider.socket.send(JSON.stringify({type:'update-center',center:item.center}));rider.version++;rider.sequence=null;rider.rows.clear();center=item.center;rider.lastSnapshot=null;
       }
       if(net.dropFirstFrame){
         await rider.wait(f=>f.type==='tracking-snapshot');
         await rider.open(item.center);
       }
       const matches=f=>{if(f.type!=='tracking-snapshot'||f.centerVersion!==rider.version)return false;assertSnapshot(f,item,cfg.mapping,cfg.directionId,accepted);return true;};
       let already=false;try{already=!!rider.lastSnapshot&&matches(rider.lastSnapshot);}catch{/* wait for new snapshot */}
       if(!already)await rider.wait(matches);
     }
     results.push({id:scenario.id,status:'PASS'});
   }catch(error){results.push({id:scenario.id,status:'FAIL',error:String(error.cause??error)});}
   finally{rider.close();await adapter.endScenario(cfg);}
 }
 assert.ok(results.length,'No scenarios selected');
 return results;
}
if(import.meta.url===pathToFileURL(resolve(process.argv[1]??'')).href){
 const file=process.argv[2];
 if(!file)throw new Error('Usage: node run.mjs <disposable real-stack adapter module> [scenario-id]');
 const adapter=(await import(pathToFileURL(resolve(file)).href)).default;
 const results=await run(adapter,{only:process.argv[3]});
 console.log(JSON.stringify(results,null,2));process.exitCode=results.some(v=>v.status==='FAIL')?1:0;
}
