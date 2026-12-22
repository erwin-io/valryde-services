import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {createClient} from 'redis';
import {WebSocket} from 'ws';
import {latLngToCell} from 'h3-js';
import {createRuntime,readRuntimeConfig,redisSocketOptions} from './runtime.mjs';
import {liveChannel} from './live-index.mjs';

const localEnv={VALRYDE_AUTH_ORIGIN:'http://127.0.0.1:3000',VALRYDE_GATEWAY_ALLOWED_ORIGINS:'http://localhost:4200',VALRYDE_GATEWAY_DATABASE_URL:'postgresql://reader:local_test@127.0.0.1:5432/valryde_test',VALRYDE_GATEWAY_REDIS_URL:'redis://127.0.0.1:6379'};
test('local and hosted configuration share validation; hosted mode requires TLS and exact origins',()=>{
  assert.equal(readRuntimeConfig(localEnv,{local:true}).port,8092);
  assert.throws(()=>readRuntimeConfig(localEnv),/HTTPS/);
  const hosted={...localEnv,VALRYDE_AUTH_ORIGIN:'https://api.example.test',VALRYDE_GATEWAY_ALLOWED_ORIGINS:'https://admin.example.test',VALRYDE_GATEWAY_DATABASE_URL:'postgresql://reader:test@db.example.test/valryde',VALRYDE_GATEWAY_REDIS_URL:'rediss://user:test@redis.example.test:6379'};
  assert.equal(readRuntimeConfig(hosted).redis.protocol,'rediss:');
  assert.deepEqual([...readRuntimeConfig({...hosted,VALRYDE_GATEWAY_ALLOWED_ORIGINS:'https://admin.example.test,https://localhost,capacitor://localhost'}).origins],
    ['https://admin.example.test','https://localhost','capacitor://localhost']);
  for(const bad of ['null','capacitor://evil.example','capacitor://localhost/','capacitor://localhost:1234','*']) {
    assert.throws(()=>readRuntimeConfig({...hosted,VALRYDE_GATEWAY_ALLOWED_ORIGINS:bad}));
  }
  assert.throws(()=>readRuntimeConfig({...hosted,VALRYDE_AUTH_ORIGIN:'capacitor://localhost'}));
  assert.throws(()=>readRuntimeConfig({...hosted,VALRYDE_GATEWAY_REDIS_URL:'redis://redis.example.test:6379'}),/TLS Redis/);
  assert.throws(()=>readRuntimeConfig({...hosted,VALRYDE_GATEWAY_DATABASE_URL:hosted.VALRYDE_GATEWAY_DATABASE_URL+'?sslmode=require'}),/Query-free/);
});
test('external Redis TLS explicitly sends SNI with hostname validation; local Redis stays cleartext',()=>{
  assert.deepEqual(redisSocketOptions(new URL('rediss://reader:fixture@redis.example.test:8443')),
    {connectTimeout:8000,rejectUnauthorized:true,servername:'redis.example.test'});
  assert.deepEqual(redisSocketOptions(new URL('redis://127.0.0.1:16379')),{connectTimeout:2000});
  assert.deepEqual(redisSocketOptions(new URL('rediss://192.0.2.10:8443')),{connectTimeout:8000,rejectUnauthorized:true});
});
const testRedis=process.env.TEST_REDIS_URL;
test('two actual gateway runtimes receive one Redis publication and deliver scoped deltas without per-fix REST', {skip:!testRedis,timeout:15000},async()=>{
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(new URL(testRedis).hostname),'disposable loopback Redis only');
  const publisher=createClient({url:testRedis});await publisher.connect();
  const direction='e5000000-0000-4000-8000-000000000001',id='e6000000-0000-4000-8000-000000000001';
  const key='valryde:tracking:v1:vehicle:'+id+':latest';
  const scope={kind:'route-direction',id:direction,center:{latitude:10.32,longitude:123.9}};
  const now=Date.now();const point={latitude:10.321,longitude:123.901,heading:45,fixTime:new Date(now).toISOString()};
  const record={schemaVersion:1,jeepneyId:id,directionId:direction,routeCompliance:'ON_ROUTE',trackerStatus:'ONLINE',commuterEligible:true,
    writerFence:'1',contextVersion:'1',revision:'1',position:point,cell:latLngToCell(point.latitude,point.longitude,7),availableUntil:new Date(now+30000).toISOString()};
  let fixture={schemaVersion:1,scope:{kind:scope.kind,id:direction},snapshotAt:new Date(now).toISOString(),availability:'AVAILABLE',vehicles:[{jeepneyId:id,directionId:direction,routeCompliance:'ON_ROUTE',position:point,availableUntil:record.availableUntil}]};
  let reads=0;
  const api=createServer((req,res)=>{
    if(req.headers.authorization!=='Bearer fixture-commuter-token.v1'||req.url!=='/api/tracking/route-directions/'+direction+'/vehicles'){res.writeHead(403).end();return;}
    reads++;res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(fixture));
  });
  const runtimes=[],sockets=[],messages=[];
  async function connect(runtime){
    const socket=new WebSocket('ws://127.0.0.1:'+runtime.server.address().port+'/api/ws',{origin:'http://localhost:4200'});
    sockets.push(socket);const received=[];messages.push(received);
    socket.on('message',v=>received.push(JSON.parse(v)));
    await once(socket,'open');socket.send(JSON.stringify({type:'authenticate',token:'fixture-commuter-token.v1',scope,capabilities:['tracking-delta-v1']}));
    return received;
  }
  async function check(predicate,lists=messages){for(let i=0;i<200;i++){if(lists.every(m=>m.some(predicate)))return;await delay(10);}assert.fail('Missing shared runtime delivery');}
  try{
    await publisher.set(key,JSON.stringify(record),{EX:30});
    api.listen(0,'127.0.0.1');await once(api,'listening');
    const env={...localEnv,VALRYDE_AUTH_ORIGIN:'http://127.0.0.1:'+api.address().port,VALRYDE_GATEWAY_REDIS_URL:testRedis};
    for(let i=0;i<2;i++){const rt=createRuntime(env,{local:true});runtimes.push(rt);await rt.ready;assert.ok(rt.isReady());rt.server.listen(0,'127.0.0.1');await once(rt.server,'listening');await connect(rt);}
    await check(m=>m.type==='tracking-snapshot'&&m.vehicles?.[0]?.tier==='live');
    assert.equal(reads,2);
    const next={...point,latitude:10.322,fixTime:new Date().toISOString()};
    const update={...record,revision:'2',position:next,cell:latLngToCell(next.latitude,next.longitude,7)};
    await publisher.set(key,JSON.stringify(update),{EX:30});assert.ok(await publisher.publish(liveChannel,JSON.stringify(update))>=2);
    await check(m=>m.type==='tracking-delta'&&m.positions?.[0]?.position.latitude===next.latitude);
    assert.equal(reads,2,'Redis publication must not trigger a REST read per viewer');
    fixture={...fixture,vehicles:[{...fixture.vehicles[0],position:next}]};
    sockets[0].terminate();const reconnect=await connect(runtimes[0]);
    await check(m=>m.type==='tracking-snapshot'&&m.vehicles?.[0]?.position.latitude===next.latitude,[reconnect]);
  }finally{
    sockets.forEach(s=>s.terminate());
    await Promise.all(runtimes.map(async rt=>{await rt.close();await new Promise(resolve=>rt.server.close(resolve));}));
    await new Promise(resolve=>api.close(resolve));await publisher.del(key);await publisher.quit();
  }
});
