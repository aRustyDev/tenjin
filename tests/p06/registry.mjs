import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const name = 'tenjin-p06';
const schema = readFileSync(new URL('../../workers/core/registry.sql', import.meta.url), 'utf8');

async function modelLoads({ python, url, token, created, storage, r2Endpoint, bucket, live }) {
  const child = spawn(python, [fileURLToPath(new URL('sdk.py', import.meta.url)), name, created.run], {
    env: {
      PATH: process.env.PATH, MLFLOW_TRACKING_URI: url, MLFLOW_REGISTRY_URI: url,
      MLFLOW_TRACKING_TOKEN: token, MLFLOW_DISABLE_AGENT_HINT: '1',
      MLFLOW_ENABLE_ARTIFACTS_PROGRESS_BAR: 'false', MLFLOW_HTTP_REQUEST_MAX_RETRIES: '0',
      ...(r2Endpoint ? { P06_STORAGE_BASE: r2Endpoint, P06_BUCKET: bucket } : {}),
    },
    stdio: ['pipe', 'pipe', live ? 'ignore' : 'inherit'], timeout: 180000,
  });
  let expired = false;
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    if (line === 'expire') {
      if (storage) {
        storage.advance(61000);
        expired = true;
        child.stdin.end('expired\n');
      } else {
        setTimeout(() => { expired = true; child.stdin.end('expired\n'); }, 11500);
      }
    } else if (line.startsWith('PASS ')) console.log(line);
  });
  await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(Error(`P06 SDK exit ${code}`)));
  });
  assert.ok(expired);
}

// Combined proof only. P06 can run independently of the expiry migration.
async function expireReplacement({ db, token, created, expiryCore, validateUrl }, call) {
  const base = `experiments/${created.experiment}/runs/${created.run}/artifacts/model/data`;
  const response = await call('mlflow-artifacts/mpu/create/' + base, { path: 'weights.txt', num_parts: 1 });
  assert.equal(response.status, 200);
  const receipt = await response.json();
  const part = receipt.credentials[0];
  if (validateUrl) validateUrl(part.url);
  else assert.equal(new URL(part.url).hostname, '127.0.0.1');
  assert.equal((await fetch(part.url, { method: 'PUT', body: 'abandoned', headers: part.headers, redirect: 'error' })).status, 200);
  const changed = await db.prepare(`UPDATE artifact_uploads SET upload_expires_at=0
    WHERE run_id=? AND path='model/data/weights.txt'`).bind(created.run).run();
  assert.equal(changed.meta.changes, 3);
  const checkVersions = async () => {
    for (const [version, expected] of [[1, '3\n'], [2, '5\n']]) {
      const grant = await call(`mlflow-artifacts/presigned/registry/${name}/${version}/data/weights.txt`);
      assert.equal(grant.status, 200);
      const signed = await grant.json();
      if (validateUrl) validateUrl(signed.url);
      else assert.equal(new URL(signed.url).hostname, '127.0.0.1');
      const bytes = await fetch(signed.url, { headers: signed.headers, redirect: 'error' });
      assert.equal(bytes.status, 200);
      assert.equal(await bytes.text(), expected);
    }
  };
  const sweep = async () => {
    const result = await expiryCore.fetch(new Request('http://core.internal/internal/artifacts/expire/' + created.experiment,
      { method: 'POST', headers: { authorization: `Bearer ${token}` } }));
    assert.equal(result.status, 200);
    return result.json();
  };
  await checkVersions();
  assert.deepEqual(await sweep(), { selected: 1, aborted: 1 });
  assert.deepEqual(await sweep(), { selected: 0, aborted: 0 });
  const row = await db.prepare('SELECT state FROM artifact_uploads WHERE upload_id=?').bind(receipt.upload_id).first();
  assert.equal(row.state, 'aborted');
  await checkVersions();
  console.log('PASS expiry aborted only the abandoned replacement and preserved both pinned versions');
}

export async function exerciseRegistry(fixture) {
  const { db, url, token, created, storage } = fixture;
  const initialUploads = (await db.prepare('SELECT count(*) AS n FROM artifact_uploads').first()).n;
  const trigger = schema.indexOf('CREATE TRIGGER');
  for (const statement of schema.slice(0, trigger).split(';').filter(s => s.trim().replace(/^--.*$/gm, '').trim())) {
    await db.prepare(statement).run();
  }
  await db.prepare(schema.slice(trigger)).run();
  // T02 actor, search and outbox schema is required by Registry writes.
  const migration = readFileSync(new URL('../../workers/core/migrations/0004_local_transactions.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '');
  for (const statement of migration.match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g) || []) {
    if (statement.trim()) await db.prepare(statement).run();
  }

  for (const action of ['read', 'write']) {
    await db.prepare('INSERT INTO model_permissions VALUES (?,?,?)').bind('fixture', name, action).run();
  }
  await modelLoads(fixture);
  const call = (path, body) => fetch(url + '/api/2.0/' + path, {
    method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const version = 'mlflow/model-versions/create';
  const alias = 'mlflow/registered-models/alias';
  const renewal = 'mlflow-artifacts/presigned/registry/' + name + '/1/data/weights.txt';
  const list = 'mlflow-artifacts/artifacts?path=registry/' + name + '/1';
  const source = `runs:/${created.run}/model`;
  const counts = async () => db.prepare(`SELECT
    (SELECT count(*) FROM model_versions) AS versions,
    (SELECT count(*) FROM model_version_files) AS pins,
    (SELECT version FROM model_aliases WHERE alias='champion') AS target,
    (SELECT count(*) FROM artifact_uploads) AS uploads`).first();
  const before = await counts();
  assert.deepEqual(before, { versions: 2, pins: 5, target: 2, uploads: initialUploads + 4 });
  // Only the disposable catalog is seeded here. No provider request is made.
  try {
    await db.prepare(`INSERT INTO artifact_uploads
      (upload_id,experiment_id,run_id,path,object_key,num_parts,state)
      VALUES ('partial',?,?,'partial/file','partial',1,'uploading'),
             ('ambiguous',?,?,'model/data','ambiguous',1,'available')`)
      .bind(created.experiment, created.run, created.experiment, created.run).run();
    assert.equal((await call(version, { name, source: `runs:/${created.run}/partial` })).status, 404);
    assert.equal((await call(version, { name, source })).status, 400);
    await db.prepare("UPDATE artifact_uploads SET path='model/bad%2Ffile' WHERE upload_id='ambiguous'").run();
    assert.equal((await call(version, { name, source })).status, 400);
  } finally {
    await db.prepare("DELETE FROM artifact_uploads WHERE upload_id IN ('partial','ambiguous')").run();
  }
  assert.deepEqual(await counts(), before);
  await assert.rejects(db.prepare(`DELETE FROM artifact_uploads WHERE upload_id=(
    SELECT upload_id FROM model_version_files WHERE version=1 AND path='data/weights.txt')`).run(),
    /FOREIGN KEY constraint failed/i);
  console.log('PASS unpublished and ambiguous sources roll back, pinned generations resist deletion');
  assert.equal((await call(version, { name, source: `runs:/${created.run}/missing` })).status, 404);
  assert.equal((await call(version, { name, source: `mlflow-artifacts:/experiments/other/runs/${created.run}/artifacts/model` })).status, 404);
  assert.equal((await call(version, { name, source, run_id: 'other' })).status, 400);
  assert.equal((await call(version, { name, source: 'https://other.invalid/model' })).status, 400);
  assert.equal((await call(version, { name, source: source + '/../nested' })).status, 400);
  assert.equal((await call(alias, { name, alias: 'champion', version: '3' })).status, 404);
  assert.equal((await call(alias, { name, alias: 'champion', version: ['1'] })).status, 400);
  assert.equal((await call('mlflow/registered-models/create', { name: 'foreign' })).status, 403);
  assert.equal((await call('mlflow-artifacts/mpu/create/registry/' + name + '/1', { path: 'bad', num_parts: 1 })).status, 400);
  assert.equal((await call('mlflow-artifacts/presigned/registry/' + name + '/1/data/extra.txt')).status, 404);

  await db.prepare("DELETE FROM permissions WHERE action='read'").run();
  assert.equal((await call(alias, { name, alias: 'champion', version: '1' })).status, 404);
  assert.equal((await call(version, { name, source })).status, 404);
  assert.equal((await call(renewal)).status, 403);
  assert.equal((await call(list)).status, 403);
  await db.prepare("INSERT INTO permissions VALUES ('fixture',?,'read')").bind(created.experiment).run();
  await db.prepare("DELETE FROM model_permissions WHERE action='write'").run();
  assert.equal((await call(alias, { name, alias: 'champion', version: '1' })).status, 403);
  assert.equal((await call(version, { name, source })).status, 403);
  assert.equal((await call(renewal)).status, 200);
  await db.prepare("DELETE FROM model_permissions WHERE action='read'").run();
  assert.equal((await call(renewal)).status, 403);
  assert.equal((await call(list)).status, 403);
  await db.prepare("INSERT INTO model_permissions VALUES ('fixture',?,'read')").bind(name).run();
  assert.deepEqual(await counts(), before);
  if (fixture.expiryCore) await expireReplacement(fixture, call);
  await db.prepare("UPDATE credentials SET revoked=1 WHERE id='fixture'").run();
  assert.equal((await call(renewal)).status, 403);
  assert.equal((await call(alias + '?name=' + name + '&alias=champion')).status, 403);
  // The combined run retains one terminal abort receipt and no additional object.
  assert.deepEqual(await counts(), { ...before, uploads: before.uploads + (fixture.expiryCore ? 1 : 0) });
  if (storage) {
    assert.equal(storage.uploads.size, 0);
    assert.equal(storage.objects.size, before.uploads);
  }
  console.log('PASS scoped Registry writes, denied renewal and unchanged snapshot after rejection');
}
