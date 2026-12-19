import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import ui from '../../workers/ui/local-search.mjs';
import { browserDownload } from '../t03/browser-recovered.mjs';
import { startStorage } from '../p07/storage.mjs';

const moduleName = process.env.MINIFLARE_MODULE ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare';
const { Miniflare } = await import(moduleName);
const keys = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
const privateKey = JSON.stringify(await crypto.subtle.exportKey('jwk', keys.privateKey));
const publicKey = JSON.stringify(await crypto.subtle.exportKey('jwk', keys.publicKey));
const storage = await startStorage();
const runStorage = await startStorage();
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
    SEARCH_CURSOR_KEY: { type: 'text', value: 'b1'.repeat(32) }, PROFILE_ROUTING: { type: 'text', value: '1' }, GRANT_SIGNING_KEY: { type: 'text', value: privateKey }, GRANT_KEY_ID: { type: 'text', value: 'test-key' } } } },
  { config: { name: 'transfer', compatibilityDate: date, manifest: { mainModule: 'workers/artifacts/transfer.mjs', modules: {
    'workers/observability.mjs': file('workers/observability.mjs'), 'workers/artifacts/transfer.mjs': file('workers/artifacts/transfer.mjs'), 'workers/artifacts/grant.mjs': file('workers/artifacts/grant.mjs'),
  } }, env: { GRANT_VERIFY_KEY: { type: 'text', value: publicKey }, GRANT_KEY_ID: { type: 'text', value: 'test-key' },
    MODEL_WEIGHTS: { type: 'fetcher', handler: request => storage.binding.fetch(request) },
    RUN_ARTIFACTS: { type: 'fetcher', handler: request => runStorage.binding.fetch(request) } } } },
] });
try {
  const db = await mf.getD1Database('DB', 'core');
  for (const path of ['workers/core/schema.sql', 'workers/core/artifacts.sql']) {
    for (const sql of readFileSync(root + '/' + path, 'utf8').split(';').filter(s => s.trim())) await db.prepare(sql).run();
  }
  // The remaining migration statements require Registry tables outside this witness.
  await db.prepare("ALTER TABLE artifact_uploads ADD COLUMN storage_profile TEXT CHECK (storage_profile IN ('model-weights', 'run-artifacts'))").run();
  await db.prepare("CREATE TABLE logged_models (model_id TEXT PRIMARY KEY, experiment_id TEXT, source_run_id TEXT, directory TEXT)").run();
  await db.prepare("INSERT INTO logged_models VALUES ('m','alpha','run1','model')").run();
  await db.prepare('CREATE TABLE runs (run_id TEXT PRIMARY KEY, experiment_id TEXT NOT NULL, user_id TEXT NOT NULL, start_time INTEGER NOT NULL, run_name TEXT NOT NULL)').run();
  const token = 'synthetic-local-token-12345';
  const digest = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString('hex');
  await db.prepare('INSERT INTO credentials VALUES (?, ?, 0, ?)').bind('test', digest, Math.floor(Date.now()/1000)+300).run();
  await db.prepare("INSERT INTO runs VALUES ('run1', 'alpha', 'user', 1, 'report run')").run();
  for (const role of ['read', 'upload']) await db.prepare('INSERT INTO permissions VALUES (?, ?, ?)').bind('test', 'alpha', role).run();
  await db.prepare(`CREATE TRIGGER fail_publication BEFORE UPDATE OF state ON artifact_uploads WHEN NEW.state='available' BEGIN SELECT RAISE(ABORT, 'injected'); END`).run();
  for (const table of ['run_params (run_id TEXT, key TEXT, value TEXT)', 'run_tags (run_id TEXT, key TEXT, value TEXT)', 'run_metrics (run_id TEXT, key TEXT, value REAL, timestamp INTEGER, step INTEGER)']) await db.prepare('CREATE TABLE ' + table).run();
  await db.prepare("INSERT INTO experiments VALUES ('alpha','visible')").run();
  const coreWorker = await mf.getWorker('core');
  const uiEnv = {LOCAL_LOOPBACK_DOWNLOADS:'1', AUTH:{async fetch(){return new Response(null,{headers:{authorization:'Bearer '+token}});}}, CORE:{fetch(req){return new URL(req.url).pathname.startsWith('/internal/browser/') ? coreWorker.fetch(req) : mf.dispatchFetch(req.url,{method:req.method,headers:Object.fromEntries(req.headers)});}}};
  await db.prepare("CREATE VIRTUAL TABLE tracking_search USING fts5(entity, entity_id UNINDEXED, content)").run();
  const aborts = [];
  const proxy = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const result = request.url.startsWith('/runs') || request.url.startsWith('/assets/') ? await ui.fetch(new Request('http://localhost'+request.url),uiEnv) : await mf.dispatchFetch('http://gateway.local' + request.url, { method: request.method,
      headers: request.headers, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
    if (request.url.includes('/mpu/abort/')) aborts.push({body: JSON.parse(Buffer.concat(chunks)), status: result.status});
    response.writeHead(result.status, Object.fromEntries(result.headers.entries())).end(Buffer.from(await result.arrayBuffer()));
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${proxy.address().port}`;
    for (const [directory, expectedProfile, expectedStorage] of [['model','model-weights',storage], ['ordinary','run-artifacts',runStorage]]) {
    const code = await new Promise((resolve, reject) => {
      const child = spawn(process.env.P07_PYTHON || process.env.PYTHON || 'python3', [new URL('./sdk-abort.py', import.meta.url).pathname, base, directory],
        { env: { PATH:process.env.PATH, MLFLOW_TRACKING_TOKEN:token, MLFLOW_HTTP_REQUEST_MAX_RETRIES:'0', MLFLOW_DISABLE_AGENT_HINT:'1', NO_PROXY:'127.0.0.1' }, stdio:'inherit' });
      child.on('error', reject); child.on('exit', resolve);
    });
    assert.equal(code,0);
    const row = await db.prepare('SELECT * FROM artifact_uploads WHERE path=?').bind(directory + '/report.html').first();
    assert.equal(row.storage_profile, expectedProfile);
    assert.deepEqual(aborts.filter(attempt => attempt.body.upload_id === row.upload_id).map(attempt => attempt.status), [409]);
    assert.equal(row.state,'completing'); assert.equal(expectedStorage.objects.size,1);
    await db.prepare('DROP TRIGGER fail_publication').run();
    await db.prepare('UPDATE artifact_uploads SET claim_expires_at=0 WHERE upload_id=?').bind(row.upload_id).run();
    const response = await mf.dispatchFetch('http://gateway.local/internal/artifacts/reconcile/'+row.upload_id, {method:'POST',headers:{authorization:'Bearer '+token}});
    // Reconciliation is intentionally private to Core, not a Gateway route.
    assert.equal(response.status,404);
    const core = await mf.getWorker('core');
    const result = await core.fetch('http://core.local/internal/artifacts/reconcile/'+row.upload_id,{method:'POST',headers:{authorization:'Bearer '+token}});
    assert.equal(result.status,200);
    assert.equal((await db.prepare('SELECT state FROM artifact_uploads WHERE upload_id=?').bind(row.upload_id).first()).state,'available');
    assert.equal(expectedStorage.objects.size,1);
    const downloadCode = await new Promise((resolve, reject) => {
      const child = spawn(process.env.P07_PYTHON || process.env.PYTHON || 'python3', [new URL('./sdk-abort.py', import.meta.url).pathname, base, directory, 'download'],
        { env: { PATH:process.env.PATH, MLFLOW_TRACKING_TOKEN:token, MLFLOW_HTTP_REQUEST_MAX_RETRIES:'0', MLFLOW_DISABLE_AGENT_HINT:'1', NO_PROXY:'127.0.0.1' }, stdio:'inherit' });
      child.on('error', reject); child.on('exit', resolve);
    });
    assert.equal(downloadCode, 0);
    if (directory === 'model') {
      await browserDownload(base, readFileSync(root + '/fixtures/shared/synthetic-report.html'));
      const afterBrowser = await db.prepare('SELECT upload_id, state FROM artifact_uploads WHERE path=?').bind(directory + '/report.html').first();
      assert.equal(afterBrowser.upload_id, row.upload_id);
      assert.equal(afterBrowser.state, 'available');
      assert.equal(expectedStorage.objects.size, 1);
      console.log('PASS browser downloaded SDK recovered generation');
    }
    console.log(`PASS SDK abort and recovery for ${expectedProfile}`);
    if (directory === 'model') await db.prepare(`CREATE TRIGGER fail_publication BEFORE UPDATE OF state ON artifact_uploads WHEN NEW.state='available' BEGIN SELECT RAISE(ABORT, 'injected'); END`).run();
    }
    assert.equal(aborts.length,2);
  } finally { await new Promise(resolve => proxy.close(resolve)); }
} finally {
  await mf.dispose();
  await storage.close();
  await runStorage.close();
}
