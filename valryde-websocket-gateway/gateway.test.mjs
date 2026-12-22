import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { createGateway } from './gateway.mjs';

test('origin/role gates, cross-instance invalidation, coordinate-free frames, and reconnect', {timeout: 4000}, async () => {
  const origin = 'https://admin.example.test';
  const admin = 'fixture-admin-token.v1';
  let committed = 0;
  const options = { origins: new Set([origin]), authorize: async token => token === admin ? 'push' : token === 'fixture-driver-token.v1' ? 'poll' : null,
    readRevision: async () => committed, pollMs: 20, sessionMs: 1000 };
  const servers = [createGateway(options), createGateway(options)];
  const sockets = [];
  try {
    for (const s of servers) { s.listen(0, '127.0.0.1'); await once(s,'listening'); }
    const connect = (i, browserOrigin = origin) => {
      const ws = new WebSocket('ws://127.0.0.1:'+servers[i].address().port+'/api/ws',{origin:browserOrigin});
      sockets.push(ws);
      return ws;
    };
    await assert.rejects(once(connect(0,'https://wrong.example.test'),'open'), /403/);
    const denied = connect(0);
    await once(denied,'open');
    const deniedClose = once(denied,'close');
    denied.send(JSON.stringify({type:'authenticate',token:'fixture-invalid-token.v1'}));
    assert.equal((await deniedClose)[0],1008);
    async function authenticate(i) {
      const socket = connect(i); await once(socket,'open');
      const received = once(socket,'message');
      socket.send(JSON.stringify({type:'authenticate',token:admin}));
      assert.deepEqual(JSON.parse((await received)[0]),{type:'ready',schemaVersion:1,mode:'push'});
      return socket;
    }
    const pair = [await authenticate(0),await authenticate(1)];
    const driver = connect(0); await once(driver,'open');
    const driverReady=once(driver,'message');
    driver.send(JSON.stringify({type:'authenticate',token:'fixture-driver-token.v1'}));
    assert.deepEqual(JSON.parse((await driverReady)[0]),{type:'ready',schemaVersion:1,mode:'poll'});
    let leaked=false;driver.on('message',()=>{leaked=true;});
    let messages = 0;
    for(const c of pair)c.on('message',()=>messages++);
    await delay(60);
    assert.equal(messages,0);
    const changes = pair.map(c=>once(c,'message'));
    committed++;
    for(const pending of changes) assert.deepEqual(JSON.parse((await pending)[0]), {type:'tracking-changed',schemaVersion:1});
    await delay(60); assert.equal(leaked,false);
    const closing = once(pair[0],'close');
    pair[0].close();
    await closing;
    await authenticate(0);
  } finally {
    sockets.forEach(s=>s.terminate());
    await Promise.all(servers.map(s=>new Promise(resolve=>s.close(resolve))));
  }
});
