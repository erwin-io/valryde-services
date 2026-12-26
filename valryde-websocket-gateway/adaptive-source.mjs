// Redis-derived delivery never grants visibility. Match the initial per-session
// REST authorization snapshot to shadow telemetry before permitting delta
// overlays; fence/context changes drop the row until REST authorizes again.
// All overlay positions are measured committed fixes, not viewer estimates.
const eligible = (live,vehicle) => live && live.commuterEligible===true &&
  live.routeCompliance==='ON_ROUTE' && vehicle.routeCompliance==='ON_ROUTE' &&
  typeof vehicle.directionId==='string' && live.directionId===vehicle.directionId &&
  live.routeId!==null && (vehicle.routeId===undefined || live.routeId===vehicle.routeId);

export function captureAuthorizedProjection(snapshot,index) {
  const authorized=new Map();
  for(const vehicle of snapshot.vehicles){
    const live=index.get(vehicle.jeepneyId);
    if(!eligible(live,vehicle)||
      Date.parse(live.position.fixTime)!==Date.parse(vehicle.position.fixTime)||
      live.position.latitude!==vehicle.position.latitude||live.position.longitude!==vehicle.position.longitude||
      live.position.heading!==vehicle.position.heading)continue;
    authorized.set(vehicle.jeepneyId,{vehicle,fence:live.writerFence,context:live.contextVersion,routeId:live.routeId??null});
  }
  return {snapshot,authorized};
}

export function adaptiveFromAuthorized(source,index,ready,now=Date.now(),scope) {
  if(!ready||source.snapshot.availability!=='AVAILABLE'){
    return {...source.snapshot,snapshotAt:new Date(now).toISOString(),availability:'UNAVAILABLE',vehicles:[]};
  }
  const vehicles=[];
  const entries=scope?.center ? index.candidates(scope.id,scope.center).flatMap(live=>{
    const allowed=source.authorized.get(live.jeepneyId);
    return allowed?[[allowed,live]]:[];
  }):[...source.authorized].map(([id,allowed])=>[allowed,index.get(id)]);
  for(const [allowed,live] of entries){
    if(!eligible(live,allowed.vehicle)||live.writerFence!==allowed.fence||
      live.contextVersion!==allowed.context||(live.routeId??null)!==allowed.routeId||
      Date.parse(live.position.fixTime)<Date.parse(allowed.vehicle.position.fixTime))continue;
    // Keep the original DB-authorized expiry bound (including lease); never
    // extend trust based solely on a Redis feed. Periodic REST reauthorization
    // refreshes the entitlement baseline and its expiry.
    const expiry=Math.min(Date.parse(allowed.vehicle.availableUntil),Date.parse(live.availableUntil));
    if(expiry<=now)continue;
    vehicles.push({...allowed.vehicle,availableUntil:new Date(expiry).toISOString(),position:{
      latitude:live.position.latitude,longitude:live.position.longitude,
      heading:live.position.heading,fixTime:live.position.fixTime,
    }});
  }
  return {...source.snapshot,snapshotAt:new Date(now).toISOString(),vehicles};
}
