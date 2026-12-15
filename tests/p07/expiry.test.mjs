import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import core from '../../workers/core/index.mjs';
import transfer from '../../workers/artifacts/transfer.mjs';

const sql = name => readFileSync(new URL('../../workers/core/' + name, import.meta.url), 'utf8');
const token = 'synthetic-expiry-token';

async function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(sql('schema.sql') + sql('artifacts.sql'));
  db.exec(`CREATE TABLE runs (run_id TEXT PRIMARY KEY, experiment_id TEXT);
    INSERT INTO runs VALUES ('run', 'alpha'), ('other', 'beta');
    INSERT INTO permissions VALUES ('janitor', 'alpha', 'upload');`);
  db.prepare("INSERT INTO credentials VALUES ('janitor', ?, 0, unixepoch() + 300)")
    .run(createHash('sha256').update(token).digest('hex'));
  const keys = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const hooks = {};
  const aborts = [];
  const STORAGE = { async fetch(request) {
    assert.equal(new URL(request.url).pathname, '/abort');
    const operation = await request.json();
    aborts.push(operation);
    return hooks.abort ? hooks.abort(operation) : Response.json({});
  } };
  const env = {
    DB: { prepare(query) {
      return { bind(...args) {
        const statement = db.prepare(query);
        return {
          first: () => statement.get(...args),
          run: () => ({ meta: statement.run(...args) }),
          all() {
            const results = statement.all(...args);
            hooks.afterSelection?.();
            return { results };
          },
        };
      } };
    } },
    GRANT_SIGNING_KEY: keys.privateKey, GRANT_KEY_ID: 'expiry-key',
    TRANSFER: { fetch: request => transfer.fetch(request, {
      GRANT_VERIFY_KEY: keys.publicKey, GRANT_KEY_ID: 'expiry-key', STORAGE,
    }) },
  };
  const add = (id, state = 'uploading', deadline = 1) => db.prepare(`INSERT INTO artifact_uploads
    (upload_id, experiment_id, run_id, path, object_key, num_parts, provider_upload_id, upload_expires_at, state)
    VALUES (?, 'alpha','run', 'partial.bin', ?, 2, ?, ?, ?)`).run(id, 'generations/' + id, 'provider-' + id, deadline, state);
  const sweep = (experiment = 'alpha') => core.fetch(new Request('http://core.internal/internal/artifacts/expire/' + experiment, {
    method: 'POST', headers: { authorization: 'Bearer ' + token },
  }), env);
  return { db, add, sweep, hooks, aborts, env };
}

test('expiry is scoped, bounded, replayable and excludes anything other than proven incomplete receipts', async t => {
  const { db, add, sweep, aborts } = await fixture(t);
  for (const state of ['available', 'reserved', 'aborting', 'completing', 'aborted']) add(state, state);
  add('legacy', 'uploading', null);
  add('fresh', 'uploading', Math.floor(Date.now() / 1000) + 60);
  for (const id of ['missing', 'other', 'pending']) add(id);
  db.exec(`UPDATE artifact_uploads SET provider_upload_id = NULL WHERE upload_id = 'missing';
    UPDATE artifact_uploads SET experiment_id = 'beta', run_id = 'other' WHERE upload_id = 'other';
    UPDATE artifact_uploads SET parts = '[]' WHERE upload_id = 'pending';`);
  for (let i = 0; i < 9; i++) add(String(i));
  assert.equal((await sweep('beta')).status, 403);
  db.exec("UPDATE permissions SET action='read'");
  assert.equal((await sweep()).status, 403);
  db.exec("UPDATE permissions SET action='upload'");
  assert.deepEqual(await (await sweep()).json(), { selected: 8, aborted: 8 });
  assert.deepEqual(await (await sweep()).json(), { selected: 1, aborted: 1 });
  assert.deepEqual(await (await sweep()).json(), { selected: 0, aborted: 0 });
  assert.deepEqual(aborts, Array.from({ length: 9 }, (_, i) => ({
    key: 'generations/' + i, providerUploadId: 'provider-' + i, uploadId: String(i),
  })));
});

test('completion, renewed deadline and an intervening fence all invalidate stale selections', async t => {
  const { db, add, sweep, hooks, aborts } = await fixture(t);
  for (const id of ['won', 'renewed', 'stale']) add(id);
  hooks.afterSelection = () => db.exec(`
    UPDATE artifact_uploads SET state='completing', claim_fence=1 WHERE upload_id='won';
    UPDATE artifact_uploads SET upload_expires_at=unixepoch()+60 WHERE upload_id='renewed';
    UPDATE artifact_uploads SET claim_fence=1 WHERE upload_id='stale';`);
  assert.deepEqual(await (await sweep()).json(), { selected: 3, aborted: 0 });
  assert.equal(aborts.length, 0);
});

test('a late completion and a second sweep cannot displace the expiry claim in flight', async t => {
  const { db, add, sweep, hooks, aborts, env } = await fixture(t);
  add('expired');
  let completion, other;
  hooks.abort = async () => {
    completion = await core.fetch(new Request('http://core.internal/api/2.0/mlflow-artifacts/mpu/complete/experiments/alpha/runs/run/artifacts', {
      method: 'POST', headers: { authorization: 'Bearer ' + token },
      body: JSON.stringify({ upload_id: 'expired', path: 'partial.bin', parts: [
        { part_number: 1, etag: 'one' }, { part_number: 2, etag: 'two' },
      ] }),
    }), env);
    other = await (await sweep()).json();
    return Response.json({});
  };
  assert.deepEqual(await (await sweep()).json(), { selected: 1, aborted: 1 });
  assert.equal(completion.status, 409);
  assert.deepEqual(other, { selected: 0, aborted: 0 });
  assert.equal(aborts.length, 1);
  assert.equal(db.prepare("SELECT state FROM artifact_uploads WHERE upload_id='expired'").get().state, 'aborted');
});

for (const [scenario, change] of [
  ['lost reply', () => { throw Error('reply lost'); }],
  ['pending response', () => Response.json({}, { status: 202 })],
  ['conflicting provider identity', db => db.exec("UPDATE artifact_uploads SET provider_upload_id='different'")],
  ['stale fence', db => db.exec('UPDATE artifact_uploads SET claim_fence=claim_fence+1')],
  ['expired claim', db => db.exec('UPDATE artifact_uploads SET claim_expires_at=0')],
  ['revocation', db => db.exec('UPDATE credentials SET revoked=1')],
]) {
  test(`expiry holds an uncertain abort after ${scenario}`, async t => {
    const { db, add, sweep, hooks, aborts } = await fixture(t);
    add('held');
    hooks.abort = () => change(db) ?? Response.json({});
    assert.equal((await sweep()).status, 503);
    assert.equal(db.prepare("SELECT state FROM artifact_uploads WHERE upload_id='held'").get().state, 'aborting');
    db.exec('UPDATE credentials SET revoked=0; UPDATE artifact_uploads SET claim_expires_at=0');
    assert.deepEqual(await (await sweep()).json(), { selected: 0, aborted: 0 });
    assert.equal(aborts.length, 1);
  });
}

test('upgrading existing receipts never invents an expiry deadline', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE artifact_uploads (upload_id TEXT PRIMARY KEY, experiment_id TEXT, state TEXT);
    INSERT INTO artifact_uploads VALUES ('old','alpha','uploading');`);
  db.exec(sql('migrations/0002_artifact_recovery.sql') + sql('migrations/0003_upload_expiry.sql'));
  assert.equal(db.prepare("SELECT upload_expires_at FROM artifact_uploads WHERE upload_id='old'").get().upload_expires_at, null);
});
