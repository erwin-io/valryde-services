import pg from 'pg';
import {isIP} from 'node:net';
import {createClient} from 'redis';
import {createGateway} from './gateway.mjs';
import {createScopeReader} from './mobile-scope.mjs';
import {createAuthorizer} from './auth.mjs';
import {LiveRouteIndex,loadLiveRouteIndex} from './live-index.mjs';
import {privateReadSecret} from './private-live-read.mjs';

const loopback=hostname=>['127.0.0.1','localhost','[::1]'].includes(hostname);
function exactOrigin(value,local) {
  const u=new URL(value);
  if (u.origin!==value || (u.protocol!=='https:' && !(local&&u.protocol==='http:'&&loopback(u.hostname)))) {
    throw new Error('Configure exact HTTPS origins (loopback HTTP only in local mode)');
  }
  return u;
}
export function readRuntimeConfig(env=process.env,{local=false}={}) {
  const authOrigin=exactOrigin(env.VALRYDE_AUTH_ORIGIN,local);
  const origins=new Set((env.VALRYDE_GATEWAY_ALLOWED_ORIGINS??'').split(',').map(s=>s.trim()).filter(Boolean));
  if(!origins.size)throw new Error('Configure trusted browser origins');
  // Only the exact designated Capacitor iOS origin is an exception to HTTPS origin parsing.
  for(const value of origins) if(value!=='capacitor://localhost') exactOrigin(value,local);
  const db=new URL(env.VALRYDE_GATEWAY_DATABASE_URL);
  if(!['postgresql:','postgres:'].includes(db.protocol)||db.search||db.hash||!db.username)throw new Error('Query-free PostgreSQL reader URL required');
  const redis=new URL(env.VALRYDE_GATEWAY_REDIS_URL);
  if(redis.hash || (redis.protocol!=='rediss:'&&!(local&&redis.protocol==='redis:'&&loopback(redis.hostname))))throw new Error('Verified TLS Redis required');
  const port=Number(env.PORT??8092);
  if(local&&(!Number.isInteger(port)||port<1024||port>65535))throw new Error('Valid local port required');
  return {authOrigin,origins,db,redis,port,local,readSecret:privateReadSecret(env.TRACKING_GATEWAY_READ_SECRET)};
}

export function redisSocketOptions(redis) {
  if(redis.protocol!=='rediss:')return {connectTimeout:2000};
  const hostname=redis.hostname.replace(/^\[|\]$/g,'');
  // TLS-terminated TCP relays must receive the target hostname in SNI.
  return {connectTimeout:8000,rejectUnauthorized:true,...(isIP(hostname)?{}:{servername:hostname})};
}
function safeRedisErrorCode(error){
  const code=error?.code??error?.name??'UNKNOWN';
  return typeof code==='string'&&/^[A-Za-z0-9_]{1,80}$/.test(code)?code:'UNKNOWN';
}

// Both Vercel and local Node use the same server, authorization and shared
// subscription. A cold instance denies live projections until its Redis
// subscription and latest-position rebuild are ready.
export function createRuntime(env=process.env,options={}) {
  const cfg=readRuntimeConfig(env,options);
  const pool=new pg.Pool({connectionString:cfg.db.href,ssl:cfg.local&&loopback(cfg.db.hostname)?false:{rejectUnauthorized:true},max:2,
    connectionTimeoutMillis:2000,statement_timeout:2500,idleTimeoutMillis:5000});
  const command=createClient({url:cfg.redis.href,disableOfflineQueue:true,socket:redisSocketOptions(cfg.redis)});
  const subscriber=command.duplicate();
  for(const client of [command,subscriber]) client.on('error',error=>console.error('Private live store unavailable',safeRedisErrorCode(error)));
  const liveIndex=new LiveRouteIndex();
  let hub,closed=false,closing;
  const ready=Promise.all([command.connect(),subscriber.connect()]).then(async()=>{
    if(closed)return;
    hub=await loadLiveRouteIndex(command,subscriber,liveIndex);
    if(closed) await hub.close();
  });
  // Hosted cold start can still safely respond to requests; failures never
  // promote an old checkpoint to live. No credentials enter logs.
  void ready.catch(()=>{liveIndex.reset();console.error('Live gateway initialization failed');});
  // Keep a cold authorized HTTP invocation alive while the shared initial
  // index rebuild runs. One readiness promise, no polling or per-viewer Redis.
  async function waitLiveReady(){
    if(closed||hub?.isReady()===true)return;
    let timer;
    try {
      await Promise.race([ready.then(()=>hub?.waitReady()),new Promise(resolve=>{timer=setTimeout(resolve,5000);})]);
    } finally { clearTimeout(timer); }
  }
  const expiration=setInterval(()=>liveIndex.expire(),1000);expiration.unref();
  const server=createGateway({origins:cfg.origins,authorize:createAuthorizer(cfg.authOrigin),
    readScope:createScopeReader(cfg.authOrigin,fetch,{includeSnapshot:true,timeoutMs:cfg.readSecret?10000:2500}),liveIndex,privateReadSecret:cfg.readSecret,waitLiveReady,authTimeoutMs:cfg.readSecret?12000:5000,liveReady:()=>!closed&&hub?.isReady()===true,
    async readRevision(){return (await pool.query('SELECT revision::text FROM dbo.admin_tracking_ws_revision WHERE stream_id')).rows[0]?.revision;}});
  function close(){
    if(closing)return closing;
    closed=true;clearInterval(expiration);liveIndex.reset();
    closing=(async()=>{
      await hub?.close().catch(()=>{});
      for(const client of [command,subscriber]) if(client.isOpen) client.destroy();
      await pool.end();
    })();
    return closing;
  }
  server.on('close',()=>void close());
  return {server,ready,close,port:cfg.port,isReady:()=>!closed&&hub?.isReady()===true};
}
