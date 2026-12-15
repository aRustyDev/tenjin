import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import gateway from '../../workers/gateway/index.mjs';
import core from '../../workers/core/index.mjs';
import transfer from '../../workers/artifacts/transfer.mjs';
import { signGrant, verifyGrant } from '../../workers/artifacts/grant.mjs';
import { startStorage } from './storage.mjs';
import { reconcileUpload } from '../../workers/core/artifacts.mjs';

test('signed delegation and direct artifact bytes stay scoped', async () => {
  const storage = await startStorage();
  const keys = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const sqlite = new DatabaseSync(':memory:');
  for (const file of ['../../workers/core/schema.sql', '../../workers/core/artifacts.sql']) sqlite.exec(readFileSync(new URL(file, import.meta.url), 'utf8'));
  sqlite.exec("CREATE TABLE runs (run_id TEXT PRIMARY KEY, experiment_id TEXT NOT NULL)");
  const token = 'synthetic-local-token-12345';
  const digest = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString('hex');
  sqlite.prepare('INSERT INTO credentials VALUES (?, ?, 0, ?)').run('fixture', digest, Math.floor(Date.now() / 1000) + 300);
  sqlite.exec("INSERT INTO runs VALUES ('run1','alpha'), ('run2','beta'); INSERT INTO permissions VALUES ('fixture','alpha','read'),('fixture','alpha','upload');");
  const DB = { prepare(sql) { return { bind(...args) { const stmt = sqlite.prepare(sql); return {
    async first() { return stmt.get(...args) ?? null; },
    async run() { return { meta: { changes: Number(stmt.run(...args).changes) } }; },
    async all() { return { results: stmt.all(...args) }; },
  }; } }; } };
  const env = { DB, GRANT_SIGNING_KEY: keys.privateKey, GRANT_KEY_ID: 'test-key',
    TRANSFER: { fetch: request => transfer.fetch(request, { GRANT_VERIFY_KEY: keys.publicKey, GRANT_KEY_ID: 'test-key', STORAGE: storage.binding }) } };
  const call = (method, path, body) => gateway.fetch(new Request('http://localhost' + path, {
    method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }), { CORE: { fetch: request => core.fetch(request, env) } });
  const root = 'experiments/alpha/runs/run1/artifacts';
  try {
    const claims = { version: 1, issuer: 'tenjin-core', keyId: 'test-key', audience: 'artifact-transfer', subject: 'fixture', org: 'local', action: 'create', resource: 'x', requestId: 'r1', expiry: Math.floor(Date.now()/1000)+30 };
    const signed = await signGrant(claims, keys.privateKey);
    assert.ok(await verifyGrant(signed, keys.publicKey, { issuer: 'tenjin-core', keyId: 'test-key', audience: 'artifact-transfer', action: 'create', resource: 'x' }));
    assert.equal(await verifyGrant(signed, keys.publicKey, { issuer: 'tenjin-core', keyId: 'test-key', audience: 'foreign', action: 'create', resource: 'x' }), null);
    assert.equal(await verifyGrant(signed, keys.publicKey, { issuer: 'tenjin-core', keyId: 'test-key', audience: 'artifact-transfer', action: 'create', resource: 'x' }, claims.expiry), null);
    assert.equal((await transfer.fetch(new Request('http://transfer/', { method: 'POST', body: JSON.stringify({ grant: signed, action: 'create', resource: 'x', operation: { key: 'tampered' } }) }),
      { GRANT_VERIFY_KEY: keys.publicKey, GRANT_KEY_ID: 'test-key', STORAGE: storage.binding })).status, 403);
    const create = await call('POST', '/api/2.0/mlflow-artifacts/mpu/create/' + root + '/nested', { path: 'hello.txt', num_parts: 1 });
    assert.equal(create.status, 200);
    const upload = await create.json();
    const tampered = new URL(upload.credentials[0].url);
    tampered.pathname = tampered.pathname.replace(/\/1$/, '/2');
    assert.equal((await fetch(tampered, { method: 'PUT', body: 'bad' })).status, 403);
    assert.equal((await call('GET', '/api/2.0/mlflow-artifacts/artifacts?path=' + root + '/nested')).status, 200);
    assert.deepEqual((await (await call('GET', '/api/2.0/mlflow-artifacts/artifacts?path=' + root + '/nested')).json()).files, []);
    const put = await fetch(upload.credentials[0].url, { method: 'PUT', body: 'hello' });
    assert.equal(put.status, 200);
    const parts = [{ part_number: 1, etag: put.headers.get('etag'), url: 'http://attacker.invalid' }];
    const completion = { path: 'hello.txt', upload_id: upload.upload_id, parts };
    assert.equal((await call('POST', '/api/2.0/mlflow-artifacts/mpu/complete/' + root + '/nested', completion)).status, 200);
    assert.equal((await call('POST', '/api/2.0/mlflow-artifacts/mpu/complete/' + root + '/nested', completion)).status, 200);
    const download = await (await call('GET', '/api/2.0/mlflow-artifacts/presigned/' + root + '/nested/hello.txt')).json();
    assert.equal(await (await fetch(download.url)).text(), 'hello');
    assert.equal((await call('POST', '/api/2.0/mlflow-artifacts/mpu/create/experiments/beta/runs/run2/artifacts', { path: 'bad', num_parts: 1 })).status, 403);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM artifact_uploads').get().n, 1);
    const abortCreate = await (await call('POST', '/api/2.0/mlflow-artifacts/mpu/create/' + root, { path: 'abort.txt', num_parts: 1 })).json();
    assert.equal((await call('POST', '/api/2.0/mlflow-artifacts/mpu/abort/' + root, { path: 'abort.txt', upload_id: abortCreate.upload_id })).status, 200);
    assert.equal((await call('POST', '/api/2.0/mlflow-artifacts/mpu/abort/' + root, { path: 'abort.txt', upload_id: abortCreate.upload_id })).status, 200);
    assert.equal((await call('GET', '/api/2.0/mlflow-artifacts/presigned/' + root + '/abort.txt')).status, 404);
    // R2 commits, but Core loses the reply and the SDK subsequently tries to abort.
    const recoveryCreate = await (await call('POST', '/api/2.0/mlflow-artifacts/mpu/create/' + root, { path: 'recover.txt', num_parts: 1 })).json();
    await assert.rejects(fetch(recoveryCreate.credentials[0].url, { method: 'PUT', headers: { 'x-fixture-interrupt': '1' }, body: 'interrupted' }));
    const recoveryPut = await fetch(recoveryCreate.credentials[0].url, { method: 'PUT', body: 'recover me' });
    const recoveryBody = { path: 'recover.txt', upload_id: recoveryCreate.upload_id, parts: [{ part_number: 1, etag: recoveryPut.headers.get('etag') }] };
    const liveTransfer = env.TRANSFER;
    let dropped = false;
    env.TRANSFER = { async fetch(request) {
      const action = (await request.clone().json()).action;
      const response = await liveTransfer.fetch(request);
      if (action === 'complete' && !dropped) { dropped = true; throw Error('lost reply'); }
      return response;
    } };
    assert.equal((await call('POST', '/api/2.0/mlflow-artifacts/mpu/complete/' + root, recoveryBody)).status, 503);
    assert.equal((await call('POST', '/api/2.0/mlflow-artifacts/mpu/abort/' + root, { path: 'recover.txt', upload_id: recoveryCreate.upload_id })).status, 409);
    assert.equal((await call('GET', '/api/2.0/mlflow-artifacts/presigned/' + root + '/recover.txt')).status, 404);
    const identity = { id: 'fixture', digest, run: 'run1', experiment: 'alpha', role: 'upload' };
    assert.equal((await reconcileUpload(env, identity, recoveryCreate.upload_id)).status, 409);
    sqlite.prepare('UPDATE artifact_uploads SET claim_expires_at = 0 WHERE upload_id = ?').run(recoveryCreate.upload_id);
    const inspectedTransfer = env.TRANSFER;
    env.TRANSFER = { async fetch(request) {
      if ((await request.clone().json()).action === 'inspect') return Response.json({ state: 'complete', writeId: 'different', size: 10 });
      return inspectedTransfer.fetch(request);
    } };
    assert.equal((await reconcileUpload(env, identity, recoveryCreate.upload_id)).status, 409);
    assert.equal(sqlite.prepare('SELECT state FROM artifact_uploads WHERE upload_id = ?').get(recoveryCreate.upload_id).state, 'completing');
    sqlite.prepare('UPDATE artifact_uploads SET claim_expires_at = 0 WHERE upload_id = ?').run(recoveryCreate.upload_id);
    env.TRANSFER = { async fetch(request) {
      const isInspect = (await request.clone().json()).action === 'inspect';
      const response = await inspectedTransfer.fetch(request);
      if (isInspect) sqlite.prepare('UPDATE artifact_uploads SET claim_fence = claim_fence + 1 WHERE upload_id = ?').run(recoveryCreate.upload_id);
      return response;
    } };
    assert.equal((await reconcileUpload(env, identity, recoveryCreate.upload_id)).status, 503);
    assert.equal(sqlite.prepare('SELECT state FROM artifact_uploads WHERE upload_id = ?').get(recoveryCreate.upload_id).state, 'completing');
    sqlite.prepare('UPDATE artifact_uploads SET claim_expires_at = 0 WHERE upload_id = ?').run(recoveryCreate.upload_id);
    env.TRANSFER = { async fetch(request) {
      const isInspect = (await request.clone().json()).action === 'inspect';
      const response = await inspectedTransfer.fetch(request);
      if (isInspect) sqlite.prepare('UPDATE artifact_uploads SET claim_expires_at = 0 WHERE upload_id = ?').run(recoveryCreate.upload_id);
      return response;
    } };
    assert.equal((await reconcileUpload(env, identity, recoveryCreate.upload_id)).status, 503);
    assert.equal(sqlite.prepare('SELECT state FROM artifact_uploads WHERE upload_id = ?').get(recoveryCreate.upload_id).state, 'completing');
    env.TRANSFER = inspectedTransfer;
    assert.deepEqual(await (await reconcileUpload(env, identity, recoveryCreate.upload_id)).json(), { state: 'available' });
    assert.equal(sqlite.prepare('SELECT claim_fence FROM artifact_uploads WHERE upload_id = ?').get(recoveryCreate.upload_id).claim_fence, 6);
    const recovered = await (await call('GET', '/api/2.0/mlflow-artifacts/presigned/' + root + '/recover.txt')).json();
    assert.equal(await (await fetch(recovered.url)).text(), 'recover me');
    assert.equal((await reconcileUpload(env, identity, recoveryCreate.upload_id)).status, 200);
    const operatorPath = '/internal/artifacts/reconcile/' + recoveryCreate.upload_id;
    assert.equal((await core.fetch(new Request('http://core.local' + operatorPath, { method: 'POST', headers: { authorization: `Bearer ${token}` } }), env)).status, 200);
    assert.equal((await call('POST', operatorPath)).status, 404);
    env.TRANSFER = liveTransfer;
    // A later reservation remains the visible generation even if the older one completes last.
    const first = await (await call('POST', '/api/2.0/mlflow-artifacts/mpu/create/' + root, { path: 'race.txt', num_parts: 1 })).json();
    const second = await (await call('POST', '/api/2.0/mlflow-artifacts/mpu/create/' + root, { path: 'race.txt', num_parts: 1 })).json();
    for (const [candidate, bytes] of [[second, 'new'], [first, 'old']]) {
      const uploaded = await fetch(candidate.credentials[0].url, { method: 'PUT', body: bytes });
      const body = { path: 'race.txt', upload_id: candidate.upload_id, parts: [{ part_number: 1, etag: uploaded.headers.get('etag') }] };
      assert.equal((await call('POST', '/api/2.0/mlflow-artifacts/mpu/complete/' + root, body)).status, 200);
    }
    const winner = await (await call('GET', '/api/2.0/mlflow-artifacts/presigned/' + root + '/race.txt')).json();
    assert.equal(await (await fetch(winner.url)).text(), 'new');
    storage.advance(61000);
    assert.equal((await fetch(upload.credentials[0].url, { method: 'PUT', body: 'bad' })).status, 403);
    assert.equal((await call('PUT', '/api/2.0/mlflow-artifacts/artifacts/' + root + '/anything')).status, 404);
    env.TRANSFER = { fetch: request => transfer.fetch(request, { GRANT_VERIFY_KEY: keys.publicKey, GRANT_KEY_ID: 'test-key', STORAGE: {
      async fetch(operation) {
        const response = await storage.binding.fetch(operation);
        if (new URL(operation.url).pathname === '/create') sqlite.exec("UPDATE credentials SET revoked = 1 WHERE id = 'fixture'");
        return response;
      },
    } }) };
    assert.equal((await call('POST', '/api/2.0/mlflow-artifacts/mpu/create/' + root, { path: 'revoked.txt', num_parts: 1 })).status, 403);
    assert.equal(sqlite.prepare("SELECT state FROM artifact_uploads WHERE path='revoked.txt'").get().state, 'reserved');
    sqlite.exec("UPDATE credentials SET revoked = 1 WHERE id = 'fixture'");
    assert.equal((await call('GET', '/api/2.0/mlflow-artifacts/presigned/' + root + '/nested/hello.txt')).status, 403);
  } finally {
    sqlite.close();
    await storage.close();
  }
});
