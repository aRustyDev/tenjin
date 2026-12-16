import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import gateway from '../../workers/gateway/index.mjs';
import core from '../../workers/core/index.mjs';
import transfer from '../../workers/artifacts/transfer.mjs';
import { reconcileUpload } from '../../workers/core/artifacts.mjs';
import { startStorage } from '../p07/storage.mjs';

test('publication failure after completion survives abort and reconciles once', async () => {
  const storage = await startStorage();
  const keys = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  for (const path of ['schema.sql', 'artifacts.sql']) {
    sqlite.exec(readFileSync(new URL('../../workers/core/' + path, import.meta.url), 'utf8'));
  }
  sqlite.exec("CREATE TABLE runs (run_id TEXT PRIMARY KEY, experiment_id TEXT NOT NULL)");
  sqlite.exec(readFileSync(new URL('../../workers/core/registry.sql', import.meta.url), 'utf8'));
  const token = 'synthetic-local-token-12345';
  const digest = createHash('sha256').update(token).digest('hex');
  sqlite.prepare('INSERT INTO credentials VALUES (?, ?, 0, ?)').run('fixture', digest, Math.floor(Date.now()/1000) + 300);
  sqlite.exec("INSERT INTO runs VALUES ('run1','alpha'); INSERT INTO permissions VALUES ('fixture','alpha','read'),('fixture','alpha','upload');");
  const DB = { prepare(sql) { return { bind(...args) { const statement = sqlite.prepare(sql); return {
    async first() { return statement.get(...args) ?? null; },
    async run() { return { meta: { changes: Number(statement.run(...args).changes) } }; },
    async all() { return { results: statement.all(...args) }; },
  }; } }; } };
  const env = { DB, GRANT_SIGNING_KEY: keys.privateKey, GRANT_KEY_ID: 'fixture',
    TRANSFER: { fetch: request => transfer.fetch(request, { GRANT_VERIFY_KEY: keys.publicKey, GRANT_KEY_ID: 'fixture', STORAGE: storage.binding }) } };
  const call = (method, path, body) => gateway.fetch(new Request('http://localhost' + path, {
    method, headers: { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }), { CORE: { fetch: request => core.fetch(request, env) } });
  const root = '/api/2.0/mlflow-artifacts/';
  const path = 'experiments/alpha/runs/run1/artifacts/model';
  const bytes = readFileSync(new URL('../../fixtures/shared/synthetic-report.html', import.meta.url));
  const expectedDigest = createHash('sha256').update(bytes).digest('hex');
  try {
    sqlite.exec("CREATE TABLE publications (upload_id TEXT NOT NULL); CREATE TRIGGER count_publication AFTER UPDATE OF state ON artifact_uploads WHEN NEW.state='available' AND OLD.state <> 'available' BEGIN INSERT INTO publications VALUES (NEW.upload_id); END;");
    const created = await call('POST', root + 'mpu/create/' + path, {path:'report.html',num_parts:1});
    assert.equal(created.status, 200);
    const upload = await created.json();
    const part = await fetch(upload.credentials[0].url, { method:'PUT', body:bytes });
    assert.equal(part.status, 200);
    sqlite.exec("CREATE TRIGGER t04_fail_publication BEFORE UPDATE OF state ON artifact_uploads WHEN NEW.state='available' BEGIN SELECT RAISE(ABORT, 'injected publication failure'); END;");
    const completion = {path:'report.html',upload_id:upload.upload_id,parts:[{part_number:1,etag:part.headers.get('etag')}]};
    assert.equal((await call('POST', root + 'mpu/complete/' + path, completion)).status, 503);
    let receipt = sqlite.prepare('SELECT * FROM artifact_uploads WHERE upload_id=?').get(upload.upload_id);
    assert.equal(receipt.state, 'completing');
    assert.equal(storage.objects.size, 1);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM publications').get().n, 0);
    assert.equal((await call('POST', root + 'mpu/abort/' + path, {path:'report.html',upload_id:upload.upload_id})).status, 409);
    assert.equal((await call('GET', root + 'presigned/' + path + '/report.html')).status, 404);
    sqlite.exec('DROP TRIGGER t04_fail_publication');
    sqlite.prepare('UPDATE artifact_uploads SET claim_expires_at=0 WHERE upload_id=?').run(upload.upload_id);
    const identity = {id:'fixture', digest, run:'run1', experiment:'alpha', role:'upload'};
    assert.deepEqual(await (await reconcileUpload(env, identity, upload.upload_id)).json(), {state:'available'});
    assert.deepEqual(await (await reconcileUpload(env, identity, upload.upload_id)).json(), {state:'available'});
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM publications WHERE upload_id=?').get(upload.upload_id).n, 1);
    receipt = sqlite.prepare('SELECT * FROM artifact_uploads WHERE upload_id=?').get(upload.upload_id);
    assert.equal(receipt.state, 'available');
    sqlite.exec("INSERT INTO registered_models VALUES ('fixture',1); INSERT INTO model_versions(name,version,run_id,source,directory,created_at) VALUES ('fixture',1,'run1','runs:/run1/model','model',1)");
    assert.equal(sqlite.prepare('SELECT upload_id FROM model_version_files WHERE name=? AND version=1').get('fixture').upload_id, upload.upload_id);
    assert.throws(() => sqlite.prepare('DELETE FROM artifact_uploads WHERE upload_id=?').run(upload.upload_id), /FOREIGN KEY/);
    const downloaded = await (await call('GET', root + 'presigned/' + path + '/report.html')).json();
    const actual = await fetch(downloaded.url);
    assert.match(actual.headers.get('content-disposition'), /^attachment/);
    assert.equal(createHash('sha256').update(Buffer.from(await actual.arrayBuffer())).digest('hex'), expectedDigest);
    assert.equal(storage.uploads.size, 0);
    assert.equal(storage.objects.size, 1);
  } finally {
    sqlite.close();
    await storage.close();
  }
});

test('profiled model generation retains its binding across recovery and download', async () => {
  const storage = await startStorage();
  const otherStorage = await startStorage();
  const keys = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  for (const path of ['schema.sql', 'artifacts.sql']) {
    sqlite.exec(readFileSync(new URL('../../workers/core/' + path, import.meta.url), 'utf8'));
  }
  sqlite.exec("CREATE TABLE runs (run_id TEXT PRIMARY KEY, experiment_id TEXT NOT NULL)");
  sqlite.exec(readFileSync(new URL('../../workers/core/registry.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../../workers/core/migrations/0006_storage_profiles.sql', import.meta.url), 'utf8'));
  sqlite.exec("CREATE TABLE logged_models (model_id TEXT PRIMARY KEY, experiment_id TEXT, source_run_id TEXT, directory TEXT); INSERT INTO logged_models VALUES ('m','alpha','run1','model')");
  const token = 'synthetic-local-token-12345';
  const digest = createHash('sha256').update(token).digest('hex');
  sqlite.prepare('INSERT INTO credentials VALUES (?, ?, 0, ?)').run('fixture', digest, Math.floor(Date.now()/1000) + 300);
  sqlite.exec("INSERT INTO runs VALUES ('run1','alpha'); INSERT INTO permissions VALUES ('fixture','alpha','read'),('fixture','alpha','upload');");
  const DB = { prepare(sql) { return { bind(...args) { const statement = sqlite.prepare(sql); return {
    async first() { return statement.get(...args) ?? null; },
    async run() { return { meta: { changes: Number(statement.run(...args).changes) } }; },
    async all() { return { results: statement.all(...args) }; },
  }; } }; } };
  const env = { DB, PROFILE_ROUTING:'1', GRANT_SIGNING_KEY: keys.privateKey, GRANT_KEY_ID: 'fixture',
    TRANSFER: { fetch: request => transfer.fetch(request, { GRANT_VERIFY_KEY: keys.publicKey, GRANT_KEY_ID: 'fixture', MODEL_WEIGHTS: storage.binding, RUN_ARTIFACTS: otherStorage.binding }) } };
  const call = (method, path, body) => gateway.fetch(new Request('http://localhost' + path, {
    method, headers: { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }), { CORE: { fetch: request => core.fetch(request, env) } });
  const root = '/api/2.0/mlflow-artifacts/';
  const path = 'experiments/alpha/runs/run1/artifacts/model';
  const bytes = readFileSync(new URL('../../fixtures/shared/synthetic-report.html', import.meta.url));
  const expectedDigest = createHash('sha256').update(bytes).digest('hex');
  try {
    sqlite.exec("CREATE TABLE publications (upload_id TEXT NOT NULL); CREATE TRIGGER count_publication AFTER UPDATE OF state ON artifact_uploads WHEN NEW.state='available' AND OLD.state <> 'available' BEGIN INSERT INTO publications VALUES (NEW.upload_id); END;");
    const created = await call('POST', root + 'mpu/create/' + path, {path:'report.html',num_parts:1});
    assert.equal(created.status, 200);
    const upload = await created.json();
    assert.equal(sqlite.prepare('SELECT storage_profile FROM artifact_uploads WHERE upload_id=?').get(upload.upload_id).storage_profile, 'model-weights');
    assert.equal(otherStorage.uploads.size, 0);
    const part = await fetch(upload.credentials[0].url, { method:'PUT', body:bytes });
    assert.equal(part.status, 200);
    sqlite.exec("CREATE TRIGGER t04_fail_publication BEFORE UPDATE OF state ON artifact_uploads WHEN NEW.state='available' BEGIN SELECT RAISE(ABORT, 'injected publication failure'); END;");
    const completion = {path:'report.html',upload_id:upload.upload_id,parts:[{part_number:1,etag:part.headers.get('etag')}]};
    assert.equal((await call('POST', root + 'mpu/complete/' + path, completion)).status, 503);
    let receipt = sqlite.prepare('SELECT * FROM artifact_uploads WHERE upload_id=?').get(upload.upload_id);
    assert.equal(receipt.state, 'completing');
    assert.equal(storage.objects.size, 1);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM publications').get().n, 0);
    assert.equal((await call('POST', root + 'mpu/abort/' + path, {path:'report.html',upload_id:upload.upload_id})).status, 409);
    assert.equal((await call('GET', root + 'presigned/' + path + '/report.html')).status, 404);
    sqlite.exec('DROP TRIGGER t04_fail_publication');
    sqlite.prepare('UPDATE artifact_uploads SET claim_expires_at=0 WHERE upload_id=?').run(upload.upload_id);
    const identity = {id:'fixture', digest, run:'run1', experiment:'alpha', role:'upload'};
    assert.deepEqual(await (await reconcileUpload(env, identity, upload.upload_id)).json(), {state:'available'});
    assert.deepEqual(await (await reconcileUpload(env, identity, upload.upload_id)).json(), {state:'available'});
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM publications WHERE upload_id=?').get(upload.upload_id).n, 1);
    receipt = sqlite.prepare('SELECT * FROM artifact_uploads WHERE upload_id=?').get(upload.upload_id);
    assert.equal(receipt.state, 'available');
    sqlite.exec("INSERT INTO registered_models VALUES ('fixture',1); INSERT INTO model_versions(name,version,run_id,source,directory,created_at) VALUES ('fixture',1,'run1','runs:/run1/model','model',1)");
    assert.equal(sqlite.prepare('SELECT upload_id FROM model_version_files WHERE name=? AND version=1').get('fixture').upload_id, upload.upload_id);
    assert.throws(() => sqlite.prepare('DELETE FROM artifact_uploads WHERE upload_id=?').run(upload.upload_id), /FOREIGN KEY/);
    const downloaded = await (await call('GET', root + 'presigned/' + path + '/report.html')).json();
    const actual = await fetch(downloaded.url);
    assert.match(actual.headers.get('content-disposition'), /^attachment/);
    assert.equal(createHash('sha256').update(Buffer.from(await actual.arrayBuffer())).digest('hex'), expectedDigest);
    assert.equal(storage.uploads.size, 0);
    assert.equal(storage.objects.size, 1);
    const runPath = 'experiments/alpha/runs/run1/artifacts/ordinary';
    const runUpload = await (await call('POST', root + 'mpu/create/' + runPath, {path:'file',num_parts:1,profile:'model-weights'})).json();
    assert.equal(sqlite.prepare('SELECT storage_profile FROM artifact_uploads WHERE upload_id=?').get(runUpload.upload_id).storage_profile, 'run-artifacts');
    assert.equal(otherStorage.uploads.size, 1);
    assert.equal((await call('POST', root + 'mpu/abort/' + runPath, {path:'file',upload_id:runUpload.upload_id})).status, 200);
    assert.equal(otherStorage.uploads.size, 0);
  } finally {
    sqlite.close();
    await storage.close();
    await otherStorage.close();
  }
});
