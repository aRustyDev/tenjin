import { readFileSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { openSync, writeSync, closeSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { DeleteObjectCommand, HeadObjectCommand, ListObjectsV2Command, ListMultipartUploadsCommand, S3Client } from '@aws-sdk/client-s3';
import { emptyInventory, preflight } from '../p07-r2/preflight.mjs';
import { exerciseRegistry } from '../p06/registry.mjs';
import { validateDestination } from '../p06/destination.mjs';
import { interruptedPut } from '../p07-r2/interrupted-put.mjs';
const live = process.env.TENJIN_R2_LIVE === '1';
const withP06 = process.argv.includes('--p06');
let journal;
if (live) {
  await preflight(process.env);
  if (!isAbsolute(process.env.TENJIN_R2_JOURNAL || '')) throw Error('TENJIN_R2_JOURNAL must be a new absolute path');
  journal = openSync(process.env.TENJIN_R2_JOURNAL, 'wx', 0o600);
}
const events = [];
const record = entry => { events.push(entry); if (journal !== undefined) writeSync(journal, JSON.stringify(entry) + '\n'); };
const moduleName=process.env.MINIFLARE_MODULE ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare';
const {Miniflare}=await import(moduleName);
const root=fileURLToPath(new URL('../..',import.meta.url));
const file=path=>({type:'esm',contents:readFileSync(root+'/'+path,'utf8')});
const keys=await crypto.subtle.generateKey('Ed25519',true,['sign','verify']);
const privateKey=JSON.stringify(await crypto.subtle.exportKey('jwk',keys.privateKey));
const publicKey=JSON.stringify(await crypto.subtle.exportKey('jwk',keys.publicKey));
const r2 = live ? null : new Miniflare({ workers: [{ config: { name: 'r2-fixture', compatibilityDate: '2026-12-06',
  manifest: { mainModule: 'fixture.mjs', modules: { 'fixture.mjs': { type: 'esm', contents: 'export default { fetch() { return new Response("fixture"); } }' } } },
  env: { BUCKET: { type: 'r2', name: 'tenjin-p07-fixture', dev: { experimentalS3Credentials: { accessKeyId: 'test-access', secretAccessKey: 'test-secret' } } } } } }] });
const endpoint=live ? process.env.R2_ENDPOINT : (await r2.ready).toString().replace(/\/$/,'')+'/cdn-cgi/local/r2/s3';
const bucket=live ? process.env.R2_BUCKET : 'tenjin-p07-fixture';
// Validate every signed destination before exposing it to a client, including
// the stock SDK's multipart and model download operations.
function validateUrl(value) {
  validateDestination(value, endpoint, bucket);
}
const bundle=process.env.P07_R2_BUNDLE || '/private/tmp/tenjin-p07-r2-bundle/r2-storage.js';
const date='2026-12-06';
let mf;
let loseComplete = false;
const storage = { type:'fetcher', handler: async request => {
  const action = new URL(request.url).pathname.slice(1);
  const operation = await request.clone().json();
  if (action === 'create') record({ state:'creating', key:operation.key, uploadId:operation.uploadId });
  if (action === 'complete') record({ state:'completing', key:operation.key, uploadId:operation.uploadId, providerUploadId:operation.providerUploadId });
  const response = await (await mf.getWorker('r2-adapter')).fetch(request);
  if (response.ok && (action === 'issue' || action === 'download')) {
    const signed = await response.clone().json();
    const urls = action === 'issue' ? signed.credentials?.map(item => item.url) : [signed.url];
    if (!Array.isArray(urls) || urls.length === 0) throw Error('Missing signed destinations');
    for (const url of urls) validateUrl(url);
  }
  if (action === 'create' && response.ok) record({ state:'uploading', key:operation.key, uploadId:operation.uploadId, providerUploadId:(await response.clone().json()).providerUploadId });
  if (action === 'complete' && response.ok && loseComplete) {
    loseComplete = false;
    return new Response(null, {status:503});
  }
  return response;
} };
mf=new Miniflare({workers:[
  {config:{name:'gateway',compatibilityDate:date,manifest:{mainModule:'workers/gateway/index.mjs',modules:{'workers/observability.mjs':file('workers/observability.mjs'),'workers/gateway/index.mjs':file('workers/gateway/index.mjs')}},env:{CORE:{type:'worker',worker:'core'}}}},
  {config:{name:'core',compatibilityDate:date,manifest:{mainModule:'workers/core/index.mjs',modules:{
    'workers/observability.mjs':file('workers/observability.mjs'),'workers/core/index.mjs':file('workers/core/index.mjs'),'workers/core/tracking.mjs':file('workers/core/tracking.mjs'),
    'workers/core/registry.mjs':file('workers/core/registry.mjs'),
    'workers/core/artifacts.mjs':file('workers/core/artifacts.mjs'),'workers/artifacts/grant.mjs':file('workers/artifacts/grant.mjs')}},
    env:{DB:{type:'d1',id:'combined-db'},TRANSFER:{type:'worker',worker:'transfer'},GRANT_SIGNING_KEY:{type:'text',value:privateKey},GRANT_KEY_ID:{type:'text',value:'test-key'}}}},
  {config:{name:'transfer',compatibilityDate:date,manifest:{mainModule:'workers/artifacts/transfer.mjs',modules:{
    'workers/observability.mjs':file('workers/observability.mjs'),'workers/artifacts/transfer.mjs':file('workers/artifacts/transfer.mjs'),'workers/artifacts/grant.mjs':file('workers/artifacts/grant.mjs')}},
    env:{GRANT_VERIFY_KEY:{type:'text',value:publicKey},GRANT_KEY_ID:{type:'text',value:'test-key'},STORAGE:storage}}},
  {config:{name:'r2-adapter',compatibilityDate:date,compatibilityFlags:['nodejs_compat'],manifest:{mainModule:'adapter.js',modules:{'adapter.js':{type:'esm',contents:readFileSync(bundle,'utf8')}}}, env:{R2_ENDPOINT:{type:'text',value:endpoint},R2_BUCKET:{type:'text',value:bucket},R2_ACCESS_KEY_ID:{type:'text',value:live ? process.env.R2_ACCESS_KEY_ID : 'test-access'},R2_SECRET_ACCESS_KEY:{type:'text',value:live ? process.env.R2_SECRET_ACCESS_KEY : 'test-secret'}, ...(withP06 ? { R2_URL_TTL_SECONDS:{type:'text',value:'10'} } : {})}}},
]});
let db;
try {
  db=await mf.getD1Database('DB','core');
  for(const path of ['workers/core/schema.sql','workers/core/artifacts.sql']) {
    for(const statement of readFileSync(root+'/'+path,'utf8').split(';').filter(s=>s.trim())) await db.prepare(statement).run();
  }
  const sql=readFileSync(root+'/workers/core/tracking.sql','utf8');
  const [before,after]=sql.split('CREATE TRIGGER experiment_creation_apply AFTER INSERT ON experiment_creation BEGIN');
  const [trigger,rest]=after.split('\nEND;');
  for(const statement of before.split(';').filter(s=>s.trim())) await db.prepare(statement).run();
  await db.prepare('CREATE TRIGGER experiment_creation_apply AFTER INSERT ON experiment_creation BEGIN'+trigger+'\nEND').run();
  for(const statement of rest.split(';').filter(s=>s.trim())) await db.prepare(statement).run();
  const token='synthetic-local-token-12345';
  const digest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))).toString('hex');
  await db.prepare('INSERT INTO credentials VALUES (?, ?, 0, ?)').bind('fixture',digest,Math.floor(Date.now()/1000)+300).run();
  await db.prepare('INSERT INTO experiment_creators VALUES (?)').bind('fixture').run();
  const url=(await mf.ready).toString().replace(/\/$/,'');
  const python=process.env.PYTHON || '/private/tmp/tenjin-p01-venv/bin/python';
  async function invoke(args) {
    return new Promise((resolve,reject)=>{
      const childEnv={PATH:process.env.PATH, MLFLOW_TRACKING_URI:url, MLFLOW_TRACKING_TOKEN:token,
        MLFLOW_DISABLE_AGENT_HINT:'1', MLFLOW_HTTP_REQUEST_MAX_RETRIES:'0', TENJIN_DISABLE_REDIRECTS:'1',
        ...(process.env.P03_LARGE === '1' ? { P03_LARGE:'1' } : {}),
        ...(process.env.MLFLOW_MULTIPART_UPLOAD_CHUNK_SIZE ? { MLFLOW_MULTIPART_UPLOAD_CHUNK_SIZE:process.env.MLFLOW_MULTIPART_UPLOAD_CHUNK_SIZE } : {}),
        ...(args[0] === 'interruption' ? { MLFLOW_MULTIPART_UPLOAD_CHUNK_SIZE:'8388608' } : {})};
      for (const name of ['CF_API_TOKEN','R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY']) delete childEnv[name];
      const child=spawn(python,[root+'/tests/integration/sdk.py',...args],{env:childEnv,stdio:['ignore','pipe',live ? 'ignore' : 'inherit']});
      let stdout=''; child.stdout.on('data',chunk=>stdout+=chunk); child.on('error',reject); child.on('exit',code=>code===0?resolve(stdout):reject(new Error(`SDK exit ${code}`)));
    });
  }
  const created=JSON.parse((await invoke(['create'])).trim());
  assert.equal(created.uri,`mlflow-artifacts:/experiments/${created.experiment}/runs/${created.run}/artifacts`);
  await db.prepare('INSERT INTO permissions VALUES (?, ?, ?)').bind('fixture',created.experiment,'upload').run();
  process.stdout.write(await invoke(['transfer',created.run,created.experiment]));
  assert.equal((await db.prepare("SELECT count(*) AS n FROM artifact_uploads WHERE state='available'").first()).n,process.env.P03_LARGE === '1' ? 3 : 1);
  const row=await db.prepare("SELECT upload_id, provider_upload_id, object_key, size FROM artifact_uploads WHERE state='available' AND path='nested/sample.txt'").first();
  assert.ok(row.provider_upload_id && row.provider_upload_id !== row.upload_id);
  assert.equal(row.size, 38);
  const rootPath=`experiments/${created.experiment}/runs/${created.run}/artifacts`;
  const call=(method,path,body) => fetch(url+path,{method,headers:{authorization:`Bearer ${token}`,...(body ? {'content-type':'application/json'} : {})},...(body ? {body:JSON.stringify(body)} : {})});
  const multipart=`/api/2.0/mlflow-artifacts/mpu/`;
  const createdUpload=await call('POST',multipart+'create/'+rootPath,{path:'interrupted.bin',num_parts:1});
  assert.equal(createdUpload.status,200);
  let partial=await createdUpload.json();
  let partialPath='interrupted.bin';
  if (process.env.TENJIN_P03_MID_TRANSFER === '1') {
    const original = await db.prepare('SELECT state, provider_upload_id, claim_fence FROM artifact_uploads WHERE upload_id=?').bind(partial.upload_id).first();
    assert.equal(original.state, 'uploading');
    assert.ok(original.provider_upload_id);
    const interrupted = await interruptedPut(partial.credentials[0].url, partial.credentials[0].headers);
    assert.ok(interrupted.bytesFlushed > 0 && interrupted.bytesFlushed < interrupted.declared);
    assert.equal((await call('GET',`/api/2.0/mlflow-artifacts/presigned/${rootPath}/interrupted.bin`)).status,404);
    const retried = await fetch(partial.credentials[0].url,{method:'PUT',body:'retry',redirect:'error'});
    assert.equal(retried.status,200);
    assert.equal((await call('GET',`/api/2.0/mlflow-artifacts/presigned/${rootPath}/interrupted.bin`)).status,404);
    const completion={path:'interrupted.bin',upload_id:partial.upload_id,parts:[{part_number:1,etag:retried.headers.get('etag')}]};
    assert.equal((await call('POST',multipart+'complete/'+rootPath,completion)).status,200);
    assert.equal((await call('POST',multipart+'complete/'+rootPath,completion)).status,200);
    const published=await db.prepare('SELECT state, provider_upload_id, claim_fence, size FROM artifact_uploads WHERE upload_id=?').bind(partial.upload_id).first();
    assert.equal(published.state,'available');
    assert.equal(published.provider_upload_id,original.provider_upload_id);
    assert.ok(published.claim_fence > original.claim_fence);
    assert.equal(published.size,5);
    const download=await call('GET',`/api/2.0/mlflow-artifacts/presigned/${rootPath}/interrupted.bin`);
    assert.equal(download.status,200);
    const signed=await download.json();
    validateUrl(signed.url);
    const recovered=await fetch(signed.url,{headers:signed.headers,redirect:'error'});
    assert.equal(recovered.status,200);
    assert.equal(await recovered.text(),'retry');
    console.log('PASS partial socket write, interrupted request, original receipt retry, guarded completion, replay and content');
    partialPath='expiry.bin';
    const expiryUpload=await call('POST',multipart+'create/'+rootPath,{path:partialPath,num_parts:1});
    assert.equal(expiryUpload.status,200);
    partial=await expiryUpload.json();
  } else {
    const controller=new AbortController(); controller.abort();
    await assert.rejects(fetch(partial.credentials[0].url,{method:'PUT',body:'partial',signal:controller.signal,redirect:'error'}));
  }
  const partialPut=await fetch(partial.credentials[0].url,{method:'PUT',body:'retry',redirect:'error'});
  assert.equal(partialPut.status,200);
  assert.equal((await call('GET',`/api/2.0/mlflow-artifacts/presigned/${rootPath}/${partialPath}`)).status,404);
  const core=await mf.getWorker('core');
  const expiryPath='/internal/artifacts/expire/'+created.experiment;
  const expire=() => core.fetch(new Request('http://core.internal'+expiryPath,{method:'POST',headers:{authorization:`Bearer ${token}`}}));
  assert.equal((await call('POST',expiryPath)).status,404);
  assert.deepEqual(await (await expire()).json(),{selected:0,aborted:0});
  assert.equal((await db.prepare('SELECT upload_expires_at > unixepoch() AS fresh FROM artifact_uploads WHERE upload_id=?').bind(partial.upload_id).first()).fresh,1);
  // Advance only the incomplete receipt in the disposable local Core database.
  await db.prepare('UPDATE artifact_uploads SET upload_expires_at=0 WHERE upload_id=?').bind(partial.upload_id).run();
  assert.deepEqual(await (await expire()).json(),{selected:1,aborted:1});
  assert.deepEqual(await (await expire()).json(),{selected:0,aborted:0});
  assert.equal((await call('POST',multipart+'abort/'+rootPath,{path:partialPath,upload_id:partial.upload_id})).status,200);
  assert.equal((await db.prepare('SELECT state FROM artifact_uploads WHERE upload_id=?').bind(partial.upload_id).first()).state,'aborted');
  console.log('PASS cancelled part request, retry, hidden partial, expiry abort and replay');
  if (process.env.TENJIN_P03_SDK_INTERRUPTION === '1') {
    process.stdout.write(await invoke(['interruption',created.run,created.experiment]));
    const rows=(await db.prepare("SELECT upload_id, provider_upload_id, state FROM artifact_uploads WHERE path='sdk-interruption/interrupted-sdk.bin' ORDER BY rowid").all()).results;
    assert.equal(rows.length,2);
    assert.equal(rows[0].state,'aborted');
    assert.equal(rows[1].state,'available');
    assert.notEqual(rows[0].upload_id,rows[1].upload_id);
    assert.notEqual(rows[0].provider_upload_id,rows[1].provider_upload_id);
    const reconcileAborted=() => core.fetch(new Request(`http://core.internal/internal/artifacts/reconcile/${rows[0].upload_id}`,{method:'POST',headers:{authorization:`Bearer ${token}`}}));
    assert.deepEqual(await (await reconcileAborted()).json(),{state:'aborted'});
    assert.deepEqual(await (await reconcileAborted()).json(),{state:'aborted'});
    console.log('PASS SDK interruption, distinct retry, original abort reconciliation and replay');
  }
  loseComplete = true;
  process.stdout.write(await invoke(['recovery',created.run,created.experiment]));
  assert.equal(loseComplete, false, 'completion fault must fire after R2 succeeds');
  const recoveryRows=(await db.prepare("SELECT * FROM artifact_uploads WHERE path='recovery/sample.txt' ORDER BY rowid").all()).results;
  assert.equal(recoveryRows.length,2);
  const [original,retry]=recoveryRows;
  assert.equal(original.state,'completing');
  assert.equal(retry.state,'available');
  assert.notEqual(original.upload_id,retry.upload_id);
  await db.prepare('UPDATE artifact_uploads SET upload_expires_at=0 WHERE path=?').bind('recovery/sample.txt').run();
  assert.deepEqual(await (await expire()).json(),{selected:0,aborted:0});
  const reconcile=() => core.fetch(new Request(`http://core.internal/internal/artifacts/reconcile/${original.upload_id}`,{method:'POST',headers:{authorization:`Bearer ${token}`}}));
  assert.equal((await reconcile()).status,409,'live claim cannot be stolen');
  await db.prepare('UPDATE artifact_uploads SET claim_expires_at=0 WHERE upload_id=?').bind(original.upload_id).run();
  const reconciled=await reconcile();
  assert.equal(reconciled.status,200);
  assert.equal((await reconciled.json()).state,'available');
  assert.equal((await reconcile()).status,200,'replay returns the terminal outcome');
  assert.equal((await db.prepare('SELECT state FROM artifact_uploads WHERE upload_id=?').bind(original.upload_id).first()).state,'available');
  console.log('PASS lost completion reply, SDK abort and retry, guarded reconciliation and replay');
  if (withP06) {
    await exerciseRegistry({ db, python, token, url, created, storage: null, expiryCore: core, r2Endpoint: endpoint, bucket, validateUrl, live });
  }
  console.log(`PASS stock MLflow SDK through workerd and ${live ? 'isolated R2' : 'local R2 S3 fixture'}`);
} finally {
  try { if (db) {
    const bucket=live ? process.env.R2_BUCKET : 'tenjin-p07-fixture';
    const client = new S3Client({region:'auto',endpoint,forcePathStyle:true,credentials:{accessKeyId:live ? process.env.R2_ACCESS_KEY_ID : 'test-access',secretAccessKey:live ? process.env.R2_SECRET_ACCESS_KEY : 'test-secret'},maxAttempts:1});
    try {
      const rows = (await db.prepare('SELECT upload_id, object_key, state FROM artifact_uploads').all()).results;
      for (const row of rows) {
        if (row.state === 'aborted') {
          try { await client.send(new HeadObjectCommand({Bucket:bucket,Key:row.object_key}));
            record({state:'hold',key:row.object_key,uploadId:row.upload_id}); process.exitCode=1;
          } catch (error) {
            if (error.$metadata?.httpStatusCode !== 404) throw error;
            record({state:'aborted',key:row.object_key,uploadId:row.upload_id});
          }
          continue;
        }
        if (row.state !== 'available') { record({state:'hold',key:row.object_key,uploadId:row.upload_id}); process.exitCode=1; continue; }
        const item = {Bucket:bucket,Key:row.object_key};
        const head = await client.send(new HeadObjectCommand(item));
        if (head.Metadata?.['write-id'] !== row.upload_id) { record({state:'hold',key:row.object_key,uploadId:row.upload_id}); process.exitCode=1; continue; }
        await client.send(new DeleteObjectCommand(item));
        try { await client.send(new HeadObjectCommand(item)); throw Error('Object remains after deletion'); }
        catch (error) { if (error.$metadata?.httpStatusCode !== 404) throw error; }
        record({state:'deleted',key:row.object_key,uploadId:row.upload_id});
      }
      const created=events.filter(event => event.state==='creating');
      for (const entry of created) {
        if (!events.some(event => ['deleted','aborted'].includes(event.state) && event.key===entry.key && event.uploadId===entry.uploadId)) {
          record({state:'hold',key:entry.key,uploadId:entry.uploadId});
          process.exitCode=1;
        }
      }
      const objects=await client.send(new ListObjectsV2Command({Bucket:bucket,MaxKeys:1}));
      let empty;
      if (live) {
        const uploads=await client.send(new ListMultipartUploadsCommand({Bucket:bucket,MaxUploads:1}));
        empty=emptyInventory(objects, uploads);
      } else {
        // Miniflare implements neither ListMultipartUploads nor ListParts. The
        // ledger verifies terminal outcomes, but cannot prove bucket inventory.
        empty=objects.KeyCount === 0 && !objects.Contents?.length && !objects.IsTruncated;
        console.log('LIMITATION local S3 simulator cannot independently list multipart uploads or parts');
      }
      if (!empty) {
        record({state:'hold',reason:'bucket inventory nonempty or incomplete'});
        process.exitCode=1;
      }
      if (!process.exitCode) console.log(live ? 'PASS teardown verified empty object and multipart inventories' : 'PASS teardown verified empty local object inventory');
    } finally { client.destroy(); }
  } } finally {
    try { await mf.dispose(); if (r2) await r2.dispose(); } finally { if (journal !== undefined) closeSync(journal); }
  }
}
