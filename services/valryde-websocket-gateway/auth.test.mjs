import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAuthorizer, modeForUser } from './auth.mjs';

test('only approved actors get a mode', () => {
  assert.equal(modeForUser({roles:['ADMIN']}),'push');
  for (const role of ['COMMUTER','DRIVER','OPERATOR']) assert.equal(modeForUser({roles:[role]}),'poll');
  for (const user of [null,{roles:'ADMIN'},{roles:[]},{roles:['UNRECOGNIZED']}]) assert.equal(modeForUser(user),null);
});

test('whoami is server-side, exact-origin and does not follow redirects', async () => {
  const auth = createAuthorizer(new URL('https://staging.example.test'), async (url, opts) => {
    assert.equal(url.href,'https://staging.example.test/api/auth/me');
    assert.equal(opts.headers.Authorization,'Bearer fixture');
    assert.equal(opts.redirect,'error');
    assert.equal(opts.cache,'no-store');
    return new Response(JSON.stringify({user:{roles:['OPERATOR']}}));
  });
  assert.equal(await auth('fixture'),'poll');
  const revoked = createAuthorizer('https://staging.example.test', async () => new Response(null,{status:401}));
  assert.equal(await revoked('fixture'),null);
});
