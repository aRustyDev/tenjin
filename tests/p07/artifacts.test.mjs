import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import gateway from '../../workers/gateway/index.mjs';
import core from '../../workers/core/index.mjs';
import transfer from '../../workers/artifacts/transfer.mjs';
import { signGrant, verifyGrant } from '../../workers/artifacts/grant.mjs';
import { startStorage } from './storage.mjs';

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
