// Actual gateway transport/projection with an injected upstream REST-snapshot fixture.
// This is intentionally not labeled full-stack or real Traccar acceptance.
import {once} from 'node:events';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
const gatewayPath=process.env.PROXIMITY_GATEWAY_MODULE;
if(!gatewayPath)throw new Error('Set PROXIMITY_GATEWAY_MODULE to tested gateway.mjs in isolated worktree');
const {createGateway}=await import(pathToFileURL(resolve(gatewayPath)));
const origin='http://127.0.0.1:4200';
export default {
 environment:'disposable-loopback',
 async beginScenario(scenario){
  const mapping=Object.fromEntries([...new Set(scenario.steps.flatMap(s=>s.vehicles.map(v=>v.id)))].map(id=>[id,randomUUID()]));
  const directionId=randomUUID(),token='fixture-'+randomUUID(),state=new Map();
  const cfg={mapping,directionId,token,origin,state,seconds:0};
  const server=createGateway({origins:new Set([origin]),authorize:async()=>null,readRevision:async()=>0,scopePollMs:25,sessionMs:120000,
    readScope:async(scope,suppliedToken)=>{
      if(scope.id!==directionId||suppliedToken!==token)return null;
      const now=Date.now(),vehicles=[];
      for(const v of state.values()){
        if(!v.online||!v.onRoute||v.route!=='01K-outbound')continue;
        const age=cfg.seconds-v.at;
        if(age>=30)continue;
        const position={latitude:v.latitude,longitude:v.longitude,heading:v.heading,fixTime:new Date(now-age*1000).toISOString()};
        vehicles.push({jeepneyId:mapping[v.id],directionId,routeCompliance:'ON_ROUTE',position,availableUntil:new Date(now+(30-age)*1000).toISOString()});
      }
      return {digest:'unused-in-adaptive',snapshot:{schemaVersion:1,scope:{kind:'route-direction',id:directionId},snapshotAt:new Date(now).toISOString(),availability:'AVAILABLE',vehicles}};
    }});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  return {...cfg,server,wsUrl:'ws://127.0.0.1:'+server.address().port+'/api/ws', clock:cfg};
 },
 async advance(step,cfg){
  cfg.clock.seconds=step.seconds;
  for(const v of step.vehicles){
   if(Math.abs(v.latitude)>90||Math.abs(v.longitude)>180)continue;
   const at=step.seconds+(v.fixOffsetSeconds??0);
   if(at<=(cfg.state.get(v.id)?.at??-Infinity))continue;
   cfg.state.set(v.id,{...v,at});
  }
 },
 async endScenario(cfg){await new Promise(resolve=>cfg.server.close(resolve));}
};
