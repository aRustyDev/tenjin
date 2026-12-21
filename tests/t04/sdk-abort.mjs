import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import ui from '../../workers/ui/local-search.mjs';
import { browserDownload } from '../t03/browser-recovered.mjs';
import { withStoragePair } from './storage-pair.mjs';
import { checkTrackingLists } from './tracking-list.mjs';

const moduleName = process.env.MINIFLARE_MODULE ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare';
const { Miniflare } = await import(moduleName);
const keys = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
const privateKey = JSON.stringify(await crypto.subtle.exportKey('jwk', keys.privateKey));
const publicKey = JSON.stringify(await crypto.subtle.exportKey('jwk', keys.publicKey));
const root = new URL('../..', import.meta.url).pathname;
const file = path => ({ type: 'esm', contents: readFileSync(root + '/' + path, 'utf8') });
const date = '2026-12-06';
function runtime(storage,runStorage) {
  return new Miniflare({ host: '127.0.0.1', workers: [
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
}
await withStoragePair(async (storage,runStorage) => {
  const mf = runtime(storage,runStorage);
  try {
    const db = await mf.getD1Database('DB', 'core');
    const manifest = JSON.parse(readFileSync(root + '/scripts/t02-d1/manifest.json'));
    const prototype = JSON.parse(readFileSync(root + '/scripts/t02-d1/prototype-manifest.json'));
    for (const path of [...manifest.fresh, ...manifest.lineage, ...prototype.after_lineage]) {
      const sql = readFileSync(root + '/' + path, 'utf8').replace(/^--.*$/gm, '');
      for (const statement of sql.match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g) || []) {
        if (statement.trim()) await db.prepare(statement).run();
      }
    }
    const token = crypto.randomUUID();
    const digest = createHash('sha256').update(token).digest('hex');
    await db.prepare('INSERT INTO credentials VALUES (?, ?, 0, ?)').bind('test', digest, Math.floor(Date.now()/1000)+300).run();
    await db.prepare("INSERT INTO experiments VALUES ('alpha','visible'),('other','neighbor')").run();
    await db.prepare("INSERT INTO runs VALUES ('run1', 'alpha', 'user', 1, 'report run'), ('run2','other','user',1,'hidden-neighbor')").run();
    await db.prepare("INSERT INTO logged_models VALUES ('m','alpha','run1','weights','model',1)").run();
    await db.prepare("INSERT INTO permissions VALUES ('test','alpha','upload')").run();
    const setRead = async enabled => {
      const result = await db.prepare(enabled ? "INSERT INTO permissions VALUES ('test','alpha','read')"
        : "DELETE FROM permissions WHERE credential_id='test' AND experiment_id='alpha' AND action='read'").run();
      assert.equal(result.meta.changes,1);
    };
    await setRead(true);
    const report = readFileSync(root + '/fixtures/shared/synthetic-report.html');
    const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
    const coreWorker = await mf.getWorker('core');
    const uiEnv = {LOCAL_LOOPBACK_DOWNLOADS:'1', AUTH:{async fetch(){return new Response(null,{headers:{authorization:'Bearer '+token}});}}, CORE:{fetch(req){return new URL(req.url).pathname.startsWith('/internal/browser/') ? coreWorker.fetch(req) : mf.dispatchFetch(req.url,{method:req.method,headers:Object.fromEntries(req.headers)});}}};
    const browserReplies = [];
    const aborts = [];
    const proxy = createServer(async (request, response) => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const result = request.url.startsWith('/runs') || request.url.startsWith('/assets/') ? await ui.fetch(new Request('http://localhost'+request.url),uiEnv) : await mf.dispatchFetch('http://gateway.local' + request.url, { method: request.method,
        headers: request.headers, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
      if (request.url.includes('/mpu/abort/')) aborts.push({body: JSON.parse(Buffer.concat(chunks)), status: result.status});
      if (request.url.startsWith('/runs/download?')) browserReplies.push([result.status, result.headers.has('location')]);
      response.writeHead(result.status, Object.fromEntries(result.headers.entries())).end(Buffer.from(await result.arrayBuffer()));
    });
    await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
    try {
      const base = `http://127.0.0.1:${proxy.address().port}`;
      const sdk = async (directory, action) => {
        const code = await new Promise((resolve, reject) => {
          const child = spawn(process.env.P07_PYTHON || process.env.PYTHON || 'python3',
            [new URL('./sdk-abort.py', import.meta.url).pathname, base, directory, action],
            { env: { PATH:process.env.PATH, TMPDIR:process.env.TMPDIR, MLFLOW_TRACKING_TOKEN:token,
              MLFLOW_HTTP_REQUEST_MAX_RETRIES:'0', MLFLOW_ENABLE_TELEMETRY:'false',
              MLFLOW_DISABLE_AGENT_HINT:'1', NO_PROXY:'127.0.0.1' }, stdio:'inherit', timeout:60000 });
          child.on('error', reject);
          child.on('exit', resolve);
        });
        assert.equal(code,0);
      };
      for (const [directory, profile, store] of [['model','model-weights',storage], ['ordinary','run-artifacts',runStorage]]) {
        const path = directory + '/report.html';
        await db.prepare(`CREATE TRIGGER fail_publication BEFORE UPDATE OF state ON artifact_uploads
          WHEN NEW.state='available' BEGIN SELECT RAISE(ABORT, 'injected'); END`).run();
        await sdk(directory,'upload');
        const row = await db.prepare('SELECT * FROM artifact_uploads WHERE path=?').bind(path).first();
        assert.equal(row.storage_profile, profile);
        assert.deepEqual(aborts.filter(attempt => attempt.body.upload_id === row.upload_id).map(attempt => attempt.status), [409]);
        assert.equal(row.state,'completing');
        assert.equal(store.objects.size,1);
        assert.equal(store.uploads.size,0);
        assert.equal(sha256(store.objects.get(row.object_key.split('/').at(-1))),sha256(report));
        await db.prepare('DROP TRIGGER fail_publication').run();
        await db.prepare('UPDATE artifact_uploads SET claim_expires_at=0 WHERE upload_id=?').bind(row.upload_id).run();
        const endpoint = '/internal/artifacts/reconcile/' + row.upload_id;
        const init = {method:'POST',headers:{authorization:'Bearer '+token}};
        assert.equal((await mf.dispatchFetch('http://gateway.local'+endpoint,init)).status,404);
        for (let attempt=0;attempt<2;attempt++) {
          const result = await coreWorker.fetch('http://core.local'+endpoint,init);
          assert.equal(result.status,200);
          assert.equal((await result.json()).state,'available');
        }
        await sdk(directory,'download');
        const query = new URLSearchParams({experiment:'alpha',run:'run1',path});
        const redirect = await fetch(base+'/runs/download?'+query,{redirect:'manual'});
        assert.equal(redirect.status,302);
        const response = await fetch(redirect.headers.get('location'),{redirect:'error'});
        assert.equal(response.status,200);
        assert.match(response.headers.get('content-disposition'),/^attachment\b/i);
        assert.equal(sha256(new Uint8Array(await response.arrayBuffer())),sha256(report));
        browserReplies.length = 0;
        await browserDownload(base,path,report,setRead);
        assert.deepEqual(browserReplies,[[403,false],[302,true]]);
        const rows = await db.prepare(`SELECT upload_id, state, claim_fence, size, storage_profile
          FROM artifact_uploads WHERE run_id='run1' AND path=?`).bind(path).all();
        assert.deepEqual(rows.results,[{upload_id:row.upload_id,state:'available',claim_fence:row.claim_fence+1,
          size:report.length,storage_profile:profile}]);
        assert.equal(store.objects.size,1);
        console.log(`PASS ${profile}: SDK abort 409, one recovery, attachment, scoped hydration, withdrawal and restored browser download`);
      }
      assert.equal(aborts.length,2);
      await checkTrackingLists({db,base,token,setRead,size:report.length});
      assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[]);
      assert.equal((await db.prepare('SELECT count(*) n FROM webhook_deliveries').first()).n,0);
    } finally { await new Promise(resolve => proxy.close(resolve)); }
  } finally { await mf.dispose(); }
});
