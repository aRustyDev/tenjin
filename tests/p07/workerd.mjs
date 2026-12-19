import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { startStorage } from './storage.mjs';

const moduleName = process.env.MINIFLARE_MODULE ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare';
const { Miniflare } = await import(moduleName);
const keys = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
const privateKey = JSON.stringify(await crypto.subtle.exportKey('jwk', keys.privateKey));
const publicKey = JSON.stringify(await crypto.subtle.exportKey('jwk', keys.publicKey));
const storage = await startStorage();
const root = new URL('../..', import.meta.url).pathname;
const file = path => ({ type: 'esm', contents: readFileSync(root + '/' + path, 'utf8') });
const date = '2026-12-06';
const mf = new Miniflare({ workers: [
  { config: { name: 'gateway', compatibilityDate: date, manifest: { mainModule: 'workers/gateway/index.mjs', modules: {
    'workers/observability.mjs': file('workers/observability.mjs'), 'workers/gateway/index.mjs': file('workers/gateway/index.mjs'),
  } }, env: { CORE: { type: 'worker', worker: 'core' } } } },
  { config: { name: 'core', compatibilityDate: date, manifest: { mainModule: 'workers/core/index.mjs', modules: {
    'workers/observability.mjs': file('workers/observability.mjs'), 'workers/core/index.mjs': file('workers/core/index.mjs'), 'workers/core/artifacts.mjs': file('workers/core/artifacts.mjs'),
    'workers/core/tracking.mjs': file('workers/core/tracking.mjs'),
    'workers/core/registry.mjs': file('workers/core/registry.mjs'),
    'workers/artifacts/grant.mjs': file('workers/artifacts/grant.mjs'),
  } }, env: { DB: { type: 'd1', id: 'p07-db' }, TRANSFER: { type: 'worker', worker: 'transfer' },
    GRANT_SIGNING_KEY: { type: 'text', value: privateKey }, GRANT_KEY_ID: { type: 'text', value: 'test-key' } } } },
  { config: { name: 'transfer', compatibilityDate: date, manifest: { mainModule: 'workers/artifacts/transfer.mjs', modules: {
    'workers/observability.mjs': file('workers/observability.mjs'), 'workers/artifacts/transfer.mjs': file('workers/artifacts/transfer.mjs'), 'workers/artifacts/grant.mjs': file('workers/artifacts/grant.mjs'),
  } }, env: { GRANT_VERIFY_KEY: { type: 'text', value: publicKey }, GRANT_KEY_ID: { type: 'text', value: 'test-key' },
    STORAGE: { type: 'fetcher', handler: request => storage.binding.fetch(request) } } } },
] });
try {
  const db = await mf.getD1Database('DB', 'core');
  for (const path of ['workers/core/schema.sql', 'workers/core/artifacts.sql']) {
    for (const sql of readFileSync(root + '/' + path, 'utf8').split(';').filter(s => s.trim())) await db.prepare(sql).run();
  }
  await db.prepare('CREATE TABLE runs (run_id TEXT PRIMARY KEY, experiment_id TEXT NOT NULL)').run();
  const token = 'synthetic-local-token-12345';
  const digest = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString('hex');
  await db.prepare('INSERT INTO credentials VALUES (?, ?, 0, ?)').bind('test', digest, Math.floor(Date.now()/1000)+300).run();
  await db.prepare("INSERT INTO runs VALUES ('run1', 'alpha')").run();
  for (const role of ['read', 'upload']) await db.prepare('INSERT INTO permissions VALUES (?, ?, ?)').bind('test', 'alpha', role).run();
  const base = (await mf.ready).toString().replace(/\/$/, '');
  const python = process.env.P07_PYTHON || '/private/tmp/tenjin-p01-venv/bin/python';
  const processResult = await new Promise((resolve, reject) => {
    const child = spawn(python, [new URL('./sdk.py', import.meta.url).pathname, base], { env: { ...process.env, MLFLOW_TRACKING_TOKEN: token }, stdio: 'inherit' });
    child.on('error', reject); child.on('exit', code => resolve(code));
  });
  assert.equal(processResult, 0, 'pinned SDK must pass');
  let proxyAttempt = false;
  const proxy = createServer(async (request, response) => {
    if (request.url === '/api/3.0/mlflow/server-info') { response.writeHead(404).end(); return; }
    if (request.method === 'PUT' && request.url.startsWith('/api/2.0/mlflow-artifacts/artifacts/')) proxyAttempt = true;
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const result = await mf.dispatchFetch('http://gateway.local' + request.url, { method: request.method,
      headers: request.headers, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
    response.writeHead(result.status, Object.fromEntries(result.headers.entries())).end(Buffer.from(await result.arrayBuffer()));
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  try {
    const fallbackBase = `http://127.0.0.1:${proxy.address().port}`;
    const fallbackResult = await new Promise((resolve, reject) => {
      const child = spawn(python, [new URL('./sdk.py', import.meta.url).pathname, fallbackBase, 'discovery-failure'], { env: { ...process.env, MLFLOW_TRACKING_TOKEN: token }, stdio: 'inherit' });
      child.on('error', reject); child.on('exit', code => resolve(code));
    });
    assert.equal(fallbackResult, 0, 'discovery fallback must be rejected');
    assert.ok(proxyAttempt, 'stock SDK attempted proxy PUT');
    assert.equal((await db.prepare('SELECT count(*) AS n FROM artifact_uploads').first()).n, process.env.P03_LARGE === '1' ? 3 : 1);
  } finally { await new Promise(resolve => proxy.close(resolve)); }
  console.log('PASS stock SDK through workerd Gateway, Core, Transfer, D1 and loopback byte storage');
} finally {
  await mf.dispose();
  await storage.close();
}
