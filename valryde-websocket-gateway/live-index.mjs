import { gridDisk, latLngToCell } from 'h3-js';
import { distanceMeters } from './proximity.mjs';

const prefix = 'valryde:tracking:v1';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const version = /^[1-9][0-9]{0,18}$/;
const compareVersion = (a,b) => BigInt(a.writerFence) < BigInt(b.writerFence) ? -1 :
  BigInt(a.writerFence) > BigInt(b.writerFence) ? 1 :
  BigInt(a.revision) < BigInt(b.revision) ? -1 : BigInt(a.revision) > BigInt(b.revision) ? 1 : 0;
const numeric = (v,min,max) => Number.isFinite(v) && v >= min && v <= max;

// Index lives once per gateway worker, not once per websocket. Records are
// private shadow state; this module never authorizes a subscription.
export class LiveRouteIndex {
  #records = new Map();
  #allRecords = new Map();
  #byVehicle = new Map();
  #allListeners = new Set();
  #versions = new Map();
  #routes = new Map();
  #listeners = new Map();
  #areas = new Map();
  #clock;
  constructor(clock = Date.now) { this.#clock=clock; }
  reset() {
    const changed=[...this.#routes.keys()], ids=[...this.#allRecords.keys()];
    this.#records.clear(); this.#allRecords.clear(); this.#versions.clear(); this.#routes.clear();
    this.#notify(changed);
    for(const route of changed)for(const listeners of this.#areas.get(route)?.values()??[])for(const listener of listeners)listener();
    for(const id of ids)this.#notifyVehicle(id);
    for(const listener of this.#allListeners)listener();
  }
  subscribe(directionId, listener) {
    if(!uuid.test(directionId)) throw new Error('Invalid route');
    const set=this.#listeners.get(directionId)??new Set();
    set.add(listener);this.#listeners.set(directionId,set);
    return ()=>{set.delete(listener);if(!set.size)this.#listeners.delete(directionId);};
  }
  subscribeArea(directionId,center,listener) {
    if(!uuid.test(directionId)||!numeric(center?.latitude,-90,90)||!numeric(center?.longitude,-180,180))
      throw new Error('Invalid area subscription');
    const regional=center.latitude>=4&&center.latitude<=22&&center.longitude>=115&&center.longitude<=128;
    if(!regional)return this.subscribe(directionId,listener);
    const cell=latLngToCell(center.latitude,center.longitude,7),cells=this.#areas.get(directionId)??new Map();
    const listeners=cells.get(cell)??new Set();
    listeners.add(listener);cells.set(cell,listeners);this.#areas.set(directionId,cells);
    return ()=>{listeners.delete(listener);if(!listeners.size)cells.delete(cell);if(!cells.size)this.#areas.delete(directionId);};
  }
  #notifyAreas(records){
    const listeners=new Set();
    for(const record of records){
      if(!record)continue;
      const cells=this.#areas.get(record.directionId);if(!cells)continue;
      let candidates;
      try{candidates=gridDisk(record.cell,10);}catch{candidates=[...cells.keys()];}
      for(const cell of candidates)for(const listener of cells.get(cell)??[])listeners.add(listener);
    }
    for(const listener of listeners)listener();
  }
  subscribeVehicles(ids,listener){
    if(ids.length>1000||ids.some(id=>!uuid.test(id)))throw new Error('Invalid vehicle scope');
    for(const id of ids){const set=this.#byVehicle.get(id)??new Set();set.add(listener);this.#byVehicle.set(id,set);}
    return ()=>{for(const id of ids){const set=this.#byVehicle.get(id);set?.delete(listener);if(set?.size===0)this.#byVehicle.delete(id);}};
  }
  subscribeAll(listener){this.#allListeners.add(listener);return ()=>this.#allListeners.delete(listener);}
  #notifyVehicle(id){for(const listener of this.#byVehicle.get(id)??[])listener();}
  #remove(id, record) {
    if (!record) return;
    this.#records.delete(id);
    const cells=this.#routes.get(record.directionId);
    const ids=cells?.get(record.cell);
    ids?.delete(id);
    if(ids?.size===0)cells.delete(record.cell);
    if(cells?.size===0)this.#routes.delete(record.directionId);
  }
  #notify(routes) {
    for (const route of routes) for (const listener of this.#listeners.get(route)??[]) listener();
  }
  apply(record) {
    if(!record || record.schemaVersion!==1 || !uuid.test(record.jeepneyId??'') ||
       !version.test(record.writerFence??'') || !version.test(record.revision??'') || !version.test(record.contextVersion??'') ||
       (record.routeId!==undefined && record.routeId!==null && (typeof record.routeId!=='string'||!uuid.test(record.routeId)))) return false;
    const prior=this.#versions.get(record.jeepneyId);
    if(prior && compareVersion(record,prior)<=0)return false;
    // Validate complete candidate before replacing version metadata, to prevent
    // malformed high-revision rows from poisoning a legitimate newer position.
    const now=this.#clock(), point=record.position;
    let row,any;
    if(point!==null){
      const fix=Date.parse(point?.fixTime), expiry=Date.parse(record.availableUntil);
      if(!numeric(point?.latitude,-90,90)||!numeric(point?.longitude,-180,180)||
        !numeric(point?.heading,0,359.999999)||!Number.isFinite(fix)||!Number.isFinite(expiry)||
        expiry-fix>30_000||expiry<=fix||fix>now+5000)return false;
      if(record.trackerStatus==='ONLINE'&&expiry>now&&fix<=now){
        const cell=latLngToCell(point.latitude,point.longitude,7);
        if(record.cell!==cell)return false;
        any={...record,cell};
        // A direction is observed telemetry, never the canonical assignment. A
        // compatible old writer may omit routeId while rolling out; an explicitly
        // unassigned v1 packet (routeId:null) must never enter a commuter index.
        if(record.routeId!==null&&uuid.test(record.directionId??'')&&record.routeCompliance==='ON_ROUTE'&&record.commuterEligible===true)row=any;
      }
    }
    const existing=this.#records.get(record.jeepneyId);
    this.#versions.set(record.jeepneyId,{writerFence:record.writerFence,revision:record.revision});
    this.#remove(record.jeepneyId,existing);
    if(any)this.#allRecords.set(record.jeepneyId,any);else this.#allRecords.delete(record.jeepneyId);
    if(row){
      this.#records.set(row.jeepneyId,row);
      const cells=this.#routes.get(row.directionId)??new Map(),ids=cells.get(row.cell)??new Set();
      ids.add(row.jeepneyId);cells.set(row.cell,ids);this.#routes.set(row.directionId,cells);
    }
    this.#notify(new Set([existing?.directionId,row?.directionId].filter(Boolean)));
    this.#notifyAreas([existing,row]);
    this.#notifyVehicle(record.jeepneyId);
    for(const listener of this.#allListeners)listener();
    return true;
  }
  get(id) {
    const record=this.#allRecords.get(id);
    return record && Date.parse(record.availableUntil)>this.#clock() ? record : null;
  }
  expire() {
    const now=this.#clock(),changed=new Set(),ids=[],expired=[];
    for(const [id,row] of this.#allRecords) if(Date.parse(row.availableUntil)<=now){
      const commuter=this.#records.get(id);this.#remove(id,commuter);
      if(commuter){changed.add(commuter.directionId);expired.push(commuter);}
      this.#allRecords.delete(id);ids.push(id);
    }
    this.#notify(changed);
    this.#notifyAreas(expired);
    for(const id of ids)this.#notifyVehicle(id);
    if(ids.length)for(const listener of this.#allListeners)listener();
  }
  /** H3 candidates + exact radius. At resolution 7, the conservative 10-ring
   * candidate region exceeds 5km in the supported Philippines pilot area. */
  candidates(directionId,center,radius=5000){
    if(!uuid.test(directionId)||!numeric(center?.latitude,-90,90)||!numeric(center?.longitude,-180,180)||
      !numeric(radius,0,5000))throw new Error('Invalid route search');
    const cells=this.#routes.get(directionId);if(!cells)return [];
    const regional=center.latitude>=4&&center.latitude<=22&&center.longitude>=115&&center.longitude<=128;
    let selection;
    try{selection=regional?gridDisk(latLngToCell(center.latitude,center.longitude,7),10):[...cells.keys()];}
    catch{selection=[...cells.keys()];}
    const result=[],now=this.#clock();
    for(const cell of selection)for(const id of cells.get(cell)??[]){
      const row=this.#records.get(id);
      if(row&&Date.parse(row.availableUntil)>now&&distanceMeters(center,row.position)<=radius)result.push(row);
    }
    return result;
  }
}

export const liveChannel=prefix+':updates';

// Subscribe before scanning, allowing ordered deltas to race safely with the
// current snapshot. On disconnect the in-memory projection is explicitly
// unavailable and callers must fail closed, not mark a durable checkpoint live.
export async function loadLiveRouteIndex(command, subscriber, index, {retryBaseMs=1000,retryMaxMs=5000}={}) {
  let ready=false, generation=0, subscribed=false, closed=false, inFlight, retryTimer, failures=0;
  let waiting, resolveWaiting;
  const connected=()=>command.isReady&&subscriber.isReady;
  const isReady=()=>!closed&&ready&&connected();
  const settleWaiters=()=>{resolveWaiting?.();waiting=undefined;resolveWaiting=undefined;};
  const clearRetry=()=>{clearTimeout(retryTimer);retryTimer=undefined;};
  const unavailable=()=>{ready=false;generation++;index.reset();};
  const disconnect=()=>{clearRetry();unavailable();scheduleRetry();};
  const parse=value=>{if(closed)return;try{index.apply(JSON.parse(value));}catch{/* malformed private packet ignored */}};
  const scheduleRetry=()=>{
    if(closed||retryTimer||!connected()||isReady())return;
    const backoff=Math.min(retryMaxMs,retryBaseMs*2**Math.min(failures,10));
    retryTimer=setTimeout(()=>{retryTimer=undefined;void rebuild();},backoff);
    retryTimer.unref?.();
  };
  // Exactly one subscribe/scan per worker, even when both sockets become ready
  // together. A failed scan must not strand the worker until the next restart.
  function rebuild(){
    if(closed||!connected())return Promise.resolve();
    if(inFlight)return inFlight;
    clearRetry();
    unavailable();
    const attempt=generation;
    inFlight=Promise.resolve().then(async()=>{
      if(!subscribed){await subscriber.subscribe(liveChannel,parse);subscribed=true;}
      for await(const keys of command.scanIterator({MATCH:prefix+':vehicle:*:latest',COUNT:200})){
        if(closed||attempt!==generation)return;
        const list=Array.isArray(keys)?keys:[keys];
        for(const key of list){
          const payload=await command.get(key);
          if(closed||attempt!==generation)return;
          if(payload)parse(payload);
        }
      }
      if(!closed&&attempt===generation&&connected()){
        ready=true;failures=0;settleWaiters();
      }
    }).catch(()=>{
      // Read or subscribe errors can occur while the clients still report ready.
      // Clear incomplete projections and retry once the shared store is reachable.
      unavailable();failures++;
    }).finally(()=>{inFlight=undefined;scheduleRetry();});
    return inFlight;
  }
  const onReady=()=>{if(!closed&&!isReady()&&!retryTimer)void rebuild();};
  for(const client of [command,subscriber]){
    client.on('error',disconnect);client.on('end',disconnect);client.on('reconnecting',disconnect);
    client.on('ready',onReady);
  }
  // Preserve fail-closed behavior on a disconnected socket; Node Redis will
  // report ready after reconnect, even if the prior scan failed.
  await rebuild();
  return {isReady,rebuild,waitReady(){
    if(isReady()||closed)return Promise.resolve();
    if(!waiting)waiting=new Promise(resolve=>{resolveWaiting=resolve;});
    if(!inFlight&&!retryTimer&&connected())void rebuild();
    return waiting;
  },async close(){
    closed=true;clearRetry();unavailable();settleWaiters();
    for(const client of [command,subscriber]){
      client.off('error',disconnect);client.off('end',disconnect);client.off('reconnecting',disconnect);
      client.off('ready',onReady);
    }
    if(subscribed&&subscriber.isReady)await subscriber.unsubscribe(liveChannel);
  }};
}
