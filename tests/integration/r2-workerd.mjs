import { readFileSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { openSync, writeSync, closeSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { DeleteObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { preflight } from '../p07-r2/preflight.mjs';
const live = process.env.TENJIN_R2_LIVE === '1';
let journal;
if (live) {
  await preflight(process.env);
  if (!isAbsolute(process.env.TENJIN_R2_JOURNAL || '')) throw Error('TENJIN_R2_JOURNAL must be a new absolute path');
  journal = openSync(process.env.TENJIN_R2_JOURNAL, 'wx', 0o600);
}
const record = entry => { if (journal !== undefined) writeSync(journal, JSON.stringify(entry) + '\n'); };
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
const bundle=process.env.P07_R2_BUNDLE || '/private/tmp/tenjin-p07-r2-bundle/r2-storage.js';
const date='2026-12-06';
let mf;
const storage = live ? { type:'fetcher', handler: async request => {
  const action = new URL(request.url).pathname.slice(1);
  const operation = await request.clone().json();
  if (action === 'create') record({ state:'creating', key:operation.key, uploadId:operation.uploadId });
  if (action === 'complete') record({ state:'completing', key:operation.key, uploadId:operation.uploadId, providerUploadId:operation.providerUploadId });
  const response = await (await mf.getWorker('r2-adapter')).fetch(request);
  if (action === 'create' && response.ok) record({ state:'uploading', key:operation.key, uploadId:operation.uploadId, providerUploadId:(await response.clone().json()).providerUploadId });
  return response;
} } : {type:'worker',worker:'r2-adapter'};
mf=new Miniflare({workers:[
  {config:{name:'gateway',compatibilityDate:date,manifest:{mainModule:'workers/gateway/index.mjs',modules:{'workers/gateway/index.mjs':file('workers/gateway/index.mjs')}},env:{CORE:{type:'worker',worker:'core'}}}},
  {config:{name:'core',compatibilityDate:date,manifest:{mainModule:'workers/core/index.mjs',modules:{
    'workers/core/index.mjs':file('workers/core/index.mjs'),'workers/core/tracking.mjs':file('workers/core/tracking.mjs'),
    'workers/core/artifacts.mjs':file('workers/core/artifacts.mjs'),'workers/artifacts/grant.mjs':file('workers/artifacts/grant.mjs')}},
    env:{DB:{type:'d1',id:'combined-db'},TRANSFER:{type:'worker',worker:'transfer'},GRANT_SIGNING_KEY:{type:'text',value:privateKey},GRANT_KEY_ID:{type:'text',value:'test-key'}}}},
  {config:{name:'transfer',compatibilityDate:date,manifest:{mainModule:'workers/artifacts/transfer.mjs',modules:{
    'workers/artifacts/transfer.mjs':file('workers/artifacts/transfer.mjs'),'workers/artifacts/grant.mjs':file('workers/artifacts/grant.mjs')}},
    env:{GRANT_VERIFY_KEY:{type:'text',value:publicKey},GRANT_KEY_ID:{type:'text',value:'test-key'},STORAGE:storage}}},
  {config:{name:'r2-adapter',compatibilityDate:date,compatibilityFlags:['nodejs_compat'],manifest:{mainModule:'adapter.js',modules:{'adapter.js':{type:'esm',contents:readFileSync(bundle,'utf8')}}}, env:{R2_ENDPOINT:{type:'text',value:endpoint},R2_BUCKET:{type:'text',value:live ? process.env.R2_BUCKET : 'tenjin-p07-fixture'},R2_ACCESS_KEY_ID:{type:'text',value:live ? process.env.R2_ACCESS_KEY_ID : 'test-access'},R2_SECRET_ACCESS_KEY:{type:'text',value:live ? process.env.R2_SECRET_ACCESS_KEY : 'test-secret'}}}},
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
      const childEnv={...process.env,MLFLOW_TRACKING_URI:url,MLFLOW_TRACKING_TOKEN:token};
      for (const name of ['CF_API_TOKEN','R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY']) delete childEnv[name];
      const child=spawn(python,[root+'/tests/integration/sdk.py',...args],{env:childEnv,stdio:['ignore','pipe','inherit']});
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
  console.log(`PASS stock MLflow SDK through workerd and ${live ? 'isolated R2' : 'local R2 S3 fixture'}`);
} finally {
  try { if (live && db) {
    const client = new S3Client({region:'auto',endpoint,forcePathStyle:true,credentials:{accessKeyId:process.env.R2_ACCESS_KEY_ID,secretAccessKey:process.env.R2_SECRET_ACCESS_KEY},maxAttempts:1});
    try {
      const rows = (await db.prepare('SELECT upload_id, object_key, state FROM artifact_uploads').all()).results;
      for (const row of rows) {
        if (row.state !== 'available') { record({state:'hold',key:row.object_key,uploadId:row.upload_id}); process.exitCode=1; continue; }
        const item = {Bucket:process.env.R2_BUCKET,Key:row.object_key};
        const head = await client.send(new HeadObjectCommand(item));
        if (head.Metadata?.['write-id'] !== row.upload_id) { record({state:'hold',key:row.object_key,uploadId:row.upload_id}); process.exitCode=1; continue; }
        await client.send(new DeleteObjectCommand(item));
        try { await client.send(new HeadObjectCommand(item)); throw Error('Object remains after deletion'); }
        catch (error) { if (error.$metadata?.httpStatusCode !== 404) throw error; }
        record({state:'deleted',key:row.object_key,uploadId:row.upload_id});
      }
    } finally { client.destroy(); }
  } } finally {
    try { await mf.dispose(); if (r2) await r2.dispose(); } finally { if (journal !== undefined) closeSync(journal); }
  }
}
