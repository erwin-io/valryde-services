import {createRuntime} from './runtime.mjs';
const runtime=createRuntime(process.env,{local:true});
await runtime.ready;
runtime.server.listen(runtime.port,'127.0.0.1',()=>console.log('Adaptive WebSocket gateway listening on loopback'));
let stopping=false;
async function stop(){
  if(stopping)return;stopping=true;
  runtime.server.close();
  const limit=setTimeout(()=>process.exit(0),5000);limit.unref();
  await runtime.close();
  process.exit(0);
}
process.on('SIGTERM',()=>void stop());
process.on('SIGINT',()=>void stop());
