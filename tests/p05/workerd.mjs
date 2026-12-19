import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const moduleName = process.env.MINIFLARE_MODULE
  ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare';
const { Miniflare } = await import(moduleName);
const root = fileURLToPath(new URL('../..', import.meta.url));
const mf = new Miniflare({ workers: [
  { config: { name: 'gateway', compatibilityDate: '2026-12-06', manifest: { mainModule: 'workers/gateway/index.mjs', modules: { 'workers/observability.mjs': { type: 'esm', contents: readFileSync(root + '/workers/observability.mjs', 'utf8') }, 'workers/gateway/index.mjs': { type: 'esm', contents: readFileSync(root + '/workers/gateway/index.mjs', 'utf8') } } }, env: { CORE: {type: 'worker', worker: 'core'} } } },
  { config: { name: 'core', compatibilityDate: '2026-12-06', manifest: { mainModule: 'workers/core/index.mjs', modules: {
    'workers/observability.mjs': { type: 'esm', contents: readFileSync(root + '/workers/observability.mjs', 'utf8') },
    'workers/core/index.mjs': { type: 'esm', contents: readFileSync(root + '/workers/core/index.mjs', 'utf8') },
    'workers/core/tracking.mjs': { type: 'esm', contents: readFileSync(root + '/workers/core/tracking.mjs', 'utf8') },
    'workers/core/registry.mjs': { type: 'esm', contents: readFileSync(root + '/workers/core/registry.mjs', 'utf8') },
    'workers/core/artifacts.mjs': { type: 'esm', contents: readFileSync(root + '/workers/core/artifacts.mjs', 'utf8') },
    'workers/artifacts/grant.mjs': { type: 'esm', contents: readFileSync(root + '/workers/artifacts/grant.mjs', 'utf8') },
  } }, env: { DB: {type: 'd1', id: 'p05-db'} } } },
] });
try {
  const db = await mf.getD1Database('DB', 'core');
  for (const sql of readFileSync(root + '/workers/core/schema.sql', 'utf8').split(';').filter(s => s.trim())) await db.prepare(sql).run();
  const token = 'synthetic-local-token-12345';
  const digest = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString('hex');
  await db.prepare('INSERT INTO credentials VALUES (?, ?, 0, ?)').bind('test', digest, Math.floor(Date.now()/1000)+300).run();
  for (const id of ['alpha', 'beta']) await db.prepare('INSERT INTO experiments VALUES (?, ?)').bind(id, id).run();
  for (const action of ['read', 'write', 'upload']) await db.prepare('INSERT INTO permissions VALUES (?, ?, ?)').bind('test', 'alpha', action).run();
  const write = id => mf.dispatchFetch('http://localhost/api/2.0/mlflow/experiments/set-experiment-tag', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-user-id':'admin' }, body: JSON.stringify({experiment_id:id,key:'color',value:'blue'}) });
  assert.equal((await write('alpha')).status, 200);
  assert.equal((await write('beta')).status, 403);
  assert.equal((await mf.dispatchFetch('http://localhost/api/2.0/mlflow-artifacts/mpu/create/experiments/beta', { method:'POST', headers:{authorization:`Bearer ${token}`},body:'{}'})).status,403);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM experiment_tags WHERE experiment_id='beta'").first()).n,0);
  await db.prepare('UPDATE credentials SET revoked=1').run();
  assert.equal((await write('alpha')).status,403);
  console.log('PASS Workers runtime, service binding, local D1 allowed write, denied write and grant, revoked token');
} finally { await mf.dispose(); }
