import { createServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { adaptiveFromAuthorized, captureAuthorizedProjection } from './adaptive-source.mjs';
import { createProximityProjection } from './proximity.mjs';
import { validateScope } from './mobile-scope.mjs';
import { createDeltaEncoder } from './tracking-delta.mjs';
import { createPrivateLiveRead } from './private-live-read.mjs';

export function createGateway({ origins, authorize, readRevision, readScope, pollMs = 2000, sessionMs = 60000,
  scopePollMs = 8000, mobileLimit = 4, scopeConcurrency = 3, clientLimit = 100, liveIndex, liveReady, privateReadSecret, waitLiveReady, authTimeoutMs = 5000, adaptiveCoalesceMs = 500 }) {
  const server = createServer(createPrivateLiveRead({secret:privateReadSecret,liveIndex,liveReady,waitLiveReady}));
  const ws = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
  const clients = new Set();
  let revision = null, timer, reading = false;
  const mobile = new Map();
  let scopeTimer, activeScopes = 0, unsubscribeAdmin, adminSignal;
  function notifyAdmin(){
    if(adminSignal!==undefined)return;
    adminSignal=setTimeout(()=>{adminSignal=undefined;for(const socket of clients)emit(socket,'tracking-changed');},100);
  }

  function removeScope(socket) {
    const state = mobile.get(socket);
    if (!state) return;
    mobile.delete(socket);
    state.cancel.abort();
    state.unsubscribe?.();
    clearTimeout(state.fleetSignal);
    clearTimeout(state.projectionTimer);
    state.token = undefined;
    if (!mobile.size) { clearInterval(scopeTimer); scopeTimer = undefined; }
  }

  function scopedClose(socket, code, reason) {
    removeScope(socket);
    if (socket.readyState === WebSocket.OPEN) socket.close(code, reason);
  }

  function sendProjection(socket,state,snapshot) {
    if(mobile.get(socket)!==state || socket.readyState!==WebSocket.OPEN)return;
    const projected=state.projection(snapshot);
    const fingerprint=JSON.stringify([projected.centerVersion,projected.availability,projected.vehicles]);
    if(fingerprint===state.digest)return;
    if(socket.bufferedAmount>512*1024){scopedClose(socket,1013,'Tracking backpressure');return;}
    const frame=state.encodeDelta ? state.encodeDelta(projected) : projected;
    if (frame !== null) socket.send(JSON.stringify(frame));
    state.digest=fingerprint;
  }
  function refreshAdaptive(socket,state) {
    if(!state.source||!liveIndex)return;
    try{sendProjection(socket,state,adaptiveFromAuthorized(state.source,liveIndex,liveReady?.()===true,Date.now(),state.scope));}
    catch{scopedClose(socket,1013,'Tracking temporarily unavailable');}
  }
  function scheduleAdaptive(socket,state) {
    if(mobile.get(socket)!==state)return;
    // A 100-fix/s input burst must not serialize 100 complete marker arrays
    // per socket. Coalesce route/cell events into a latest-state batch; outage
    // and explicit center changes still refresh immediately.
    if(liveReady?.()!==true){clearTimeout(state.projectionTimer);state.projectionTimer=undefined;refreshAdaptive(socket,state);return;}
    if(state.projectionTimer!==undefined)return;
    state.projectionTimer=setTimeout(()=>{
      state.projectionTimer=undefined;
      refreshAdaptive(socket,state);
    },adaptiveCoalesceMs);
  }
  function pollScopes() {
    // Earliest due scope first: an admitted but uninitialized socket has next=0.
    // Fixed Map order can starve it when reauthorization is continuously due.
    const due = [...mobile.entries()].sort((a,b)=>a[1].next-b[1].next);
    for (const [socket, state] of due) {
      if (activeScopes >= scopeConcurrency) break;
      if (state.working || state.next > Date.now() || socket.readyState !== WebSocket.OPEN) continue;
      state.working = true;
      activeScopes++;
      void (async () => {
        try {
          const result = await readScope(state.scope, state.token, state.cancel.signal);
          if (mobile.get(socket) !== state || socket.readyState !== WebSocket.OPEN) return;
          if (result === null) { scopedClose(socket, 1008, 'Tracking scope not authorized'); return; }
          if (state.projection) {
            if (state.digest === undefined) {
              state.clearAuth();
              emit(socket, 'ready', 'push');
            }
            if(liveIndex){
              state.source=captureAuthorizedProjection(result.snapshot,liveIndex,state.source);
              if(state.scope.kind==='route'){
                state.unsubscribe?.();
                state.unsubscribe=liveIndex.subscribeVehicles([...state.source.authorized.keys()],()=>scheduleAdaptive(socket,state));
              }else state.unsubscribe??=(state.scope.center
                ? liveIndex.subscribeArea(state.scope.id,state.scope.center,()=>scheduleAdaptive(socket,state))
                : liveIndex.subscribe(state.scope.id,()=>scheduleAdaptive(socket,state)));
              refreshAdaptive(socket,state);
            }else sendProjection(socket,state,result.snapshot);
          } else {
            if(liveIndex&&result.snapshot&&state.scope.kind==='fleet-group'){
              // Existing fleet clients still use their scoped REST reconciliation.
              // Subscribe solely to the IDs in the freshly authorized response.
              state.unsubscribe?.();
              state.unsubscribe=liveIndex.subscribeVehicles(result.snapshot.vehicles.map(v=>v.jeepneyId),()=>{
                if(mobile.get(socket)!==state||state.fleetSignal!==undefined)return;
                state.fleetSignal=setTimeout(()=>{
                  state.fleetSignal=undefined;
                  if(mobile.get(socket)===state)emit(socket,'tracking-changed');
                },100);
              });
            }
            const digest=typeof result==='string'?result:result.digest;
            if (state.digest === undefined) {
              state.clearAuth();
              emit(socket, 'ready', 'push');
            } else if (state.digest !== digest) emit(socket, 'tracking-changed');
            state.digest = digest;
          }
        } catch {
          scopedClose(socket, 1013, 'Tracking temporarily unavailable');
        } finally {
          state.next = Date.now() + scopePollMs;
          state.working = false;
          activeScopes--;
        }
      })();
    }
  }

  function subscribe(socket, scope, token, clearAuth, delta) {
    if (mobile.size >= mobileLimit) {
      socket.close(1013, 'Tracking capacity reached');
      return;
    }
    mobile.set(socket, { scope, token, clearAuth, next: 0, working: false, cancel: new AbortController(),
      projection: scope.center || (delta && ['route-direction','route'].includes(scope.kind)) ? createProximityProjection(scope) : undefined,
      encodeDelta: delta ? createDeltaEncoder() : undefined });
    scopeTimer ??= setInterval(pollScopes, Math.max(10, Math.min(250, scopePollMs)));
    pollScopes();
  }
  function emit(socket, type, mode) {
    if (socket.readyState === WebSocket.OPEN && socket.bufferedAmount < 8192) {
      socket.send(JSON.stringify({ type, schemaVersion: 1, ...(mode ? { mode } : {}) }));
    } else socket.terminate();
  }
  async function poll() {
    if (reading || !clients.size) return;
    reading = true;
    try {
      const next = String(await readRevision());
      if (!/^[0-9]+$/.test(next)) throw new Error('Invalid revision');
      if (revision !== null && revision !== next) for (const socket of clients) emit(socket, 'tracking-changed');
      revision = next;
    } catch {
      for (const socket of clients) socket.close(1013, 'Tracking temporarily unavailable');
      revision = null;
    } finally { reading = false; }
  }
  server.on('upgrade', (req, conn, head) => {
    if (!['/api/ws', '/api/admin/tracking/ws'].includes(req.url) || !origins.has(req.headers.origin) || ws.clients.size >= clientLimit) {
      conn.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    ws.handleUpgrade(req, conn, head, async socket => {
      let attempted = false;
      const authLimit = setTimeout(() => scopedClose(socket, 1008, 'Authentication required'), authTimeoutMs);
      const expiry = setTimeout(() => scopedClose(socket, 1008, 'Reauthenticate'), sessionMs);
      socket.on('error', () => socket.terminate());
      socket.on('close', () => {
        clearTimeout(authLimit); clearTimeout(expiry); clients.delete(socket); removeScope(socket);
        if (!clients.size) { clearInterval(timer); timer = undefined; revision = null; unsubscribeAdmin?.(); unsubscribeAdmin=undefined;clearTimeout(adminSignal);adminSignal=undefined; }
      });
      socket.on('message', async (data, binary) => {
        if (binary) { scopedClose(socket, 1008, 'Read only'); return; }
        if (attempted) {
          const state = mobile.get(socket);
          try {
            const value = JSON.parse(data.toString());
            const scope = state?.projection && state.scope.center && validateScope({...state.scope, center: value.center});
            if (!scope?.center || state.digest === undefined || value?.type !== 'update-center' ||
                Object.keys(value).length !== 2) { scopedClose(socket, 1008, 'Read only'); return; }
            const instant = Date.now();
            if (instant - (state.lastCenterChange ?? -Infinity) < 1000) {
              scopedClose(socket, 1008, 'Center update rate exceeded'); return;
            }
            state.lastCenterChange = instant;
            state.scope = scope;
            state.projection.updateCenter(scope.center);
            if(liveIndex){
              state.unsubscribe?.();
              clearTimeout(state.projectionTimer);state.projectionTimer=undefined;
              state.unsubscribe=scope.kind==='route'
                ? liveIndex.subscribeVehicles([...state.source.authorized.keys()],()=>scheduleAdaptive(socket,state))
                : liveIndex.subscribeArea(scope.id,scope.center,()=>scheduleAdaptive(socket,state));
              refreshAdaptive(socket,state);
            }
            state.next = 0;
            pollScopes();
          } catch { scopedClose(socket, 1008, 'Read only'); }
          return;
        }
        attempted = true;
        try {
          const value = JSON.parse(data.toString());
          if (value?.type !== 'authenticate' || typeof value.token !== 'string' ||
              !/^[A-Za-z0-9._-]{20,4000}$/.test(value.token)) {
            socket.close(1008, 'Not authorized'); return;
          }
          if ('scope' in value) {
            const scope = validateScope(value.scope);
            const delta = Object.hasOwn(value, 'capabilities');
            if (scope === null || req.url !== '/api/ws' || Object.keys(value).length !== (delta ? 4 : 3) ||
                (delta && (!['route-direction','route'].includes(scope.kind) || !Array.isArray(value.capabilities) || value.capabilities.length !== 1 ||
                  value.capabilities[0] !== 'tracking-delta-v1'))) {
              socket.close(1008, 'Tracking scope not authorized'); return;
            }
            if (readScope === undefined) { socket.close(1013, 'Tracking temporarily unavailable'); return; }
            subscribe(socket, scope, value.token, () => clearTimeout(authLimit), delta);
            return;
          }
          const mode = await authorize(value.token);
          if (mode !== 'push' && mode !== 'poll') { socket.close(1008, 'Not authorized'); return; }
          if (socket.readyState !== WebSocket.OPEN) return;
          clearTimeout(authLimit);
          if (mode === 'poll') { emit(socket, 'ready', 'poll'); return; }
          if (revision === null) {
            const baseline = String(await readRevision());
            if (!/^[0-9]+$/.test(baseline)) throw new Error('Invalid revision');
            revision ??= baseline;
          }
          if (socket.readyState !== WebSocket.OPEN) return;
          clients.add(socket);
          if(liveIndex)unsubscribeAdmin??=liveIndex.subscribeAll(notifyAdmin);
          // Clients always reconcile via authorized REST on this message.
          emit(socket, 'ready', 'push');
          if (!timer) {
            timer = setInterval(() => void poll(), pollMs);
            void poll();
          }
        } catch { socket.close(1008, 'Not authorized'); }
      });
    });
  });
  return server;
}
