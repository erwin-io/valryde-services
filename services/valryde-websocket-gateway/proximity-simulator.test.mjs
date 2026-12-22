import './proximity-acceptance/scenarios.test.mjs';

import {test} from 'node:test';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
test('all deterministic scenarios traverse actual WebSocket gateway with authorized upstream fixture', {timeout:60000}, async () => {
  const cwd=fileURLToPath(new URL('.', import.meta.url));
  const {stdout}=await promisify(execFile)(process.execPath,
    ['proximity-acceptance/run.mjs','proximity-acceptance/gateway-fixture.mjs'],
    {cwd,env:{...process.env,PROXIMITY_GATEWAY_MODULE:'./gateway.mjs'},timeout:55000});
  const results=JSON.parse(stdout);
  assert.equal(results.length,23);
  assert.ok(results.every(x=>x.status==='PASS'));
});
