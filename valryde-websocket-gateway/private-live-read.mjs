import { createHash, timingSafeEqual } from 'node:crypto';

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const maxRequestBytes=40960, maxResponseBytes=1048576;
const digest=value=>createHash('sha256').update(value).digest();
export function privateReadSecret(value) {
  if(value===undefined||value==='')return undefined;
  if(!/^[A-Za-z0-9_-]{32,256}$/.test(value))throw Error('Invalid TRACKING_GATEWAY_READ_SECRET');
  return value;
}
function respond(res,status,body) {
  res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});
  res.end(body===undefined?'':JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve,reject)=>{
    let length=0, chunks=[],done=false;
    const timer=setTimeout(()=>finish(new Error('timeout')),3000);
    function finish(error,value) {
      if(done)return;done=true;clearTimeout(timer);
      req.off('data',data);req.off('end',end);req.off('aborted',abort);req.off('error',abort);
      if(error){req.on('error',()=>{});req.resume();reject(error);}else resolve(value);
    }
    function data(chunk){length+=chunk.length;if(length>maxRequestBytes){finish(new Error('too-large'));return;} chunks.push(chunk);}
    function end(){finish(undefined,Buffer.concat(chunks).toString('utf8'));}
    function abort(){finish(new Error('aborted'));}
    req.on('data',data);req.on('end',end);req.on('aborted',abort);req.on('error',abort);
  });
}
function project(row) {
  const p=row.position;
  return {schemaVersion:row.schemaVersion,jeepneyId:row.jeepneyId,writerFence:row.writerFence,
    contextVersion:row.contextVersion,revision:row.revision,routeId:row.routeId??null,directionId:row.directionId,
    routeCompliance:row.routeCompliance,trackerStatus:row.trackerStatus,motionStatus:row.motionStatus,
    commuterEligible:row.commuterEligible,routeCorridorEligible:row.routeCorridorEligible===true,distanceM:row.distanceM,availableUntil:row.availableUntil,
    position:{latitude:p.latitude,longitude:p.longitude,heading:p.heading,fixTime:p.fixTime,speedKph:p.speedKph}};
}
export function createPrivateLiveRead({secret,liveIndex,liveReady,waitLiveReady}) {
  const expected=secret===undefined?undefined:digest('Bearer '+secret);
  return async (req,res)=>{
    if(req.method!=='POST'||req.url!=='/api/ws'){res.writeHead(426).end();return;}
    if(!expected||!liveIndex){respond(res,404);return;}
    // Never allow browser-origin calls; only server-to-server authenticated reads.
    const header=req.headers.authorization;
    if(req.headers.origin!==undefined||typeof header!=='string'||header.length>264||
       !timingSafeEqual(digest(header),expected)){req.resume();respond(res,403);return;}
    if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type']??'')){req.resume();respond(res,415);return;}
    if(Number(req.headers['content-length']??0)>maxRequestBytes){req.resume();respond(res,413);return;}
    let body;
    try{body=await readBody(req);}catch(error){respond(res,error.message==='too-large'?413:400);return;}
    let input;
    try{input=JSON.parse(body);}catch{respond(res,400);return;}
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==1||
       !Array.isArray(input.jeepneyIds)||input.jeepneyIds.length>1000||
       input.jeepneyIds.some(id=>typeof id!=='string'||!uuid.test(id))){
      respond(res,400);return;
    }
    if(liveReady?.()!==true){
      try { await waitLiveReady?.(); } catch { /* still unavailable */ }
      if(liveReady?.()!==true){respond(res,503);return;}
    }
    try{
      const records=[...new Set(input.jeepneyIds)].flatMap(id=>{const row=liveIndex.get(id);return row?[project(row)]:[];});
      const payload=JSON.stringify({records});
      if(Buffer.byteLength(payload)>maxResponseBytes){respond(res,503);return;}
      res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'}).end(payload);
    }catch{respond(res,503);}
  };
}
