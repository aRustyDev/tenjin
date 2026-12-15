import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import gateway from '../../workers/gateway/index.mjs';
import core from '../../workers/core/index.mjs';

const token = 'synthetic-local-token-12345';
const digest = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString('hex');

function setup() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../../workers/core/schema.sql', import.meta.url), 'utf8'));
  sqlite.exec(`INSERT INTO experiments VALUES ('alpha', 'Alpha'), ('beta', 'Beta');
    INSERT INTO credentials VALUES ('fixture', '${digest}', 0, ${Math.floor(Date.now() / 1000) + 300});
    INSERT INTO permissions VALUES ('fixture', 'alpha', 'read'), ('fixture', 'alpha', 'write'), ('fixture', 'alpha', 'upload');
    CREATE TABLE transfer_grants (experiment_id TEXT);`);
  const DB = { prepare(sql) { return { bind(...args) { const stmt = sqlite.prepare(sql); return {
    async first() { return stmt.get(...args) ?? null; },
    async run() { return { meta: { changes: stmt.run(...args).changes } }; },
  }; } }; } };
  const CORE = { fetch: request => core.fetch(request, { DB }) };
  async function call(method, path, body, headers = {}) {
    const init = { method, headers: { authorization: `Bearer ${token}`, ...headers } };
    if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body);
    return gateway.fetch(new Request('http://localhost' + path, init), { CORE });
  }
  return { sqlite, call, CORE };
}

const read = id => `/api/2.0/mlflow/experiments/get?experiment_id=${id}`;
const write = '/api/2.0/mlflow/experiments/set-experiment-tag';
const upload = id => `/api/2.0/mlflow-artifacts/mpu/create/experiments/${id}`;

test('allowed scoped read and write reach the assigned experiment', async () => {
  const { sqlite, call } = setup();
  try {
    const response = await call('GET', read('alpha'));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).experiment.experiment_id, 'alpha');
    assert.equal((await call('POST', write, { experiment_id: 'alpha', key: 'color', value: 'blue' })).status, 200);
    assert.equal(sqlite.prepare("SELECT value FROM experiment_tags WHERE experiment_id='alpha'").get().value, 'blue');
  } finally { sqlite.close(); }
});

test('foreign resource cannot be read, written, or receive a transfer grant', async () => {
  const { sqlite, call } = setup();
  try {
    assert.equal((await call('GET', read('beta'))).status, 403);
    assert.equal((await call('POST', write, { experiment_id: 'beta', key: 'color', value: 'red' }, { 'x-user-id': 'admin', 'x-org-id': 'beta' })).status, 403);
    assert.equal((await call('POST', upload('beta'), {})).status, 403);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM experiment_tags').get().n, 0);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM transfer_grants').get().n, 0);
    assert.equal((await call('POST', upload('alpha'), {})).status, 501);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM transfer_grants').get().n, 0);
  } finally { sqlite.close(); }
});

test('revoked, expired, malformed and missing credentials fail closed', async () => {
  const { sqlite, call } = setup();
  try {
    assert.equal((await call('GET', read('alpha'), undefined, { authorization: '' })).status, 401);
    assert.equal((await call('GET', read('alpha'), undefined, { authorization: 'Bearer short' })).status, 401);
    assert.equal((await call('GET', read('alpha'), undefined, { authorization: 'Bearer unknown-token-123456789' })).status, 403);
    sqlite.exec("UPDATE credentials SET revoked=1 WHERE id='fixture'");
    assert.equal((await call('POST', write, { experiment_id: 'alpha', key: 'color', value: 'red' })).status, 403);
    sqlite.exec("UPDATE credentials SET revoked=0, expires_at=0 WHERE id='fixture'");
    assert.equal((await call('GET', read('alpha'))).status, 403);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM experiment_tags').get().n, 0);
  } finally { sqlite.close(); }
});

test('a read-only credential cannot write within its own resource', async () => {
  const { sqlite, call } = setup();
  try {
    sqlite.exec("DELETE FROM permissions WHERE credential_id='fixture' AND action='write'");
    assert.equal((await call('GET', read('alpha'))).status, 200);
    assert.equal((await call('POST', write, { experiment_id: 'alpha', key: 'color', value: 'red' })).status, 403);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM experiment_tags').get().n, 0);
  } finally { sqlite.close(); }
});

test('unsupported routes and unavailable Core fail closed', async () => {
  const { sqlite, call } = setup();
  try {
    assert.equal((await call('GET', '/api/3.0/mlflow/unsupported')).status, 404);
    const response = await gateway.fetch(new Request('http://localhost/api/2.0/mlflow/experiments/get?experiment_id=alpha', { headers: { authorization: `Bearer ${token}` } }), { CORE: { fetch() { throw Error('down'); } } });
    assert.equal(response.status, 503);
  } finally { sqlite.close(); }
});
