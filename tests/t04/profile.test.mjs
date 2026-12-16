import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import transfer from '../../workers/artifacts/transfer.mjs';
import { signGrant } from '../../workers/artifacts/grant.mjs';
import { fixtureExternalSource } from './external-source.mjs';

test('signed profile selects the matching storage binding and cannot be changed', async () => {
  const keys = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const calls = [];
  const binding = name => ({async fetch(request) {
    calls.push([name, new URL(request.url).pathname, await request.json()]);
    return Response.json({binding:name});
  }});
  const env = {GRANT_VERIFY_KEY:keys.publicKey, GRANT_KEY_ID:'fixture',
    MODEL_WEIGHTS:binding('weights'), RUN_ARTIFACTS:binding('runs'), STORAGE:binding('legacy')};
  async function command(operation, change) {
    const action = 'inspect', resource = 'fixture/resource';
    const operationHash = createHash('sha256').update(JSON.stringify(operation)).digest('hex');
    const grant = await signGrant({version:1,issuer:'tenjin-core',keyId:'fixture',
      audience:'artifact-transfer',subject:'fixture',org:'fixture',action,resource,
      requestId:crypto.randomUUID(),expiry:Math.floor(Date.now()/1000)+30,operationHash},keys.privateKey);
    return transfer.fetch(new Request('http://transfer.internal/', {method:'POST',
      body:JSON.stringify({grant,action,resource,operation:change ?? operation})}),env);
  }
  assert.equal((await (await command({profile:'model-weights',key:'same'})).json()).binding,'weights');
  assert.equal((await (await command({profile:'run-artifacts',key:'same'})).json()).binding,'runs');
  assert.equal((await (await command({key:'same'})).json()).binding,'legacy');
  assert.equal((await command({profile:'model-weights',key:'same'},{profile:'run-artifacts',key:'same'})).status,403);
  assert.equal((await command({profile:'unrecognized',key:'same'})).status,400);
  delete env.MODEL_WEIGHTS;
  assert.equal((await command({profile:'model-weights',key:'same'})).status,503);
  assert.deepEqual(calls.map(call => call[0]),['weights','runs','legacy']);
});

test('external fixture preserves only allowed credential-free references without fetching', () => {
  const schemes = ['https','s3'];
  for (const value of ['https://example.invalid/path/model', 's3://fixture/model']) {
    assert.equal(fixtureExternalSource(value,schemes),value);
  }
  for (const value of ['file:///etc/passwd','https://alice:secret@example.invalid/a',
    'https://example.invalid/a?token=secret','https://example.invalid/a#secret',
    's3:///missing-host','invalid']) {
    assert.equal(fixtureExternalSource(value,schemes),null);
  }
});
