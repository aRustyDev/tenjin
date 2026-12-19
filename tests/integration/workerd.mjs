import { readFileSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { startStorage } from '../p07/storage.mjs';
import { exerciseRegistry } from '../p06/registry.mjs';
const moduleName=process.env.MINIFLARE_MODULE ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare';
const {Miniflare}=await import(moduleName);
const root=fileURLToPath(new URL('../..',import.meta.url));
const file=path=>({type:'esm',contents:readFileSync(root+'/'+path,'utf8')});
const keys=await crypto.subtle.generateKey('Ed25519',true,['sign','verify']);
const privateKey=JSON.stringify(await crypto.subtle.exportKey('jwk',keys.privateKey));
const publicKey=JSON.stringify(await crypto.subtle.exportKey('jwk',keys.publicKey));
const storage=await startStorage();
const date='2026-12-06';
const mf=new Miniflare({workers:[
  {config:{name:'gateway',compatibilityDate:date,manifest:{mainModule:'workers/gateway/index.mjs',modules:{'workers/observability.mjs':file('workers/observability.mjs'),'workers/gateway/index.mjs':file('workers/gateway/index.mjs')}},env:{CORE:{type:'worker',worker:'core'}}}},
  {config:{name:'core',compatibilityDate:date,manifest:{mainModule:'workers/core/index.mjs',modules:{
    'workers/observability.mjs':file('workers/observability.mjs'),'workers/core/index.mjs':file('workers/core/index.mjs'),'workers/core/tracking.mjs':file('workers/core/tracking.mjs'),
    'workers/core/registry.mjs':file('workers/core/registry.mjs'),
    'workers/core/artifacts.mjs':file('workers/core/artifacts.mjs'),'workers/artifacts/grant.mjs':file('workers/artifacts/grant.mjs')}},
    env:{DB:{type:'d1',id:'combined-db'},TRANSFER:{type:'worker',worker:'transfer'},GRANT_SIGNING_KEY:{type:'text',value:privateKey},GRANT_KEY_ID:{type:'text',value:'test-key'}}}},
  {config:{name:'transfer',compatibilityDate:date,manifest:{mainModule:'workers/artifacts/transfer.mjs',modules:{
    'workers/observability.mjs':file('workers/observability.mjs'),'workers/artifacts/transfer.mjs':file('workers/artifacts/transfer.mjs'),'workers/artifacts/grant.mjs':file('workers/artifacts/grant.mjs')}},
    env:{GRANT_VERIFY_KEY:{type:'text',value:publicKey},GRANT_KEY_ID:{type:'text',value:'test-key'},STORAGE:{type:'fetcher',handler:request=>storage.binding.fetch(request)}}}},
]});
try {
  const db=await mf.getD1Database('DB','core');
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
      const child=spawn(python,[root+'/tests/integration/sdk.py',...args],{env:{PATH:process.env.PATH,MLFLOW_TRACKING_URI:url,MLFLOW_TRACKING_TOKEN:token,MLFLOW_DISABLE_AGENT_HINT:'1'},stdio:['ignore','pipe','inherit']});
      let stdout=''; child.stdout.on('data',chunk=>stdout+=chunk); child.on('error',reject); child.on('exit',code=>code===0?resolve(stdout):reject(new Error(`SDK exit ${code}`)));
    });
  }
  const created=JSON.parse((await invoke(['create'])).trim());
  assert.equal(created.uri,`mlflow-artifacts:/experiments/${created.experiment}/runs/${created.run}/artifacts`);
  await db.prepare('INSERT INTO permissions VALUES (?, ?, ?)').bind('fixture',created.experiment,'upload').run();
  process.stdout.write(await invoke(['transfer',created.run,created.experiment]));
  assert.equal((await db.prepare("SELECT count(*) AS n FROM artifact_uploads WHERE state='available'").first()).n,1);
  console.log('PASS combined stock SDK through workerd, local D1 and loopback storage');
  const withExpiry = process.argv.includes('--p06-with-expiry');
  if (process.argv.includes('--p06') || withExpiry) {
    const expiryCore = withExpiry ? await mf.getWorker('core') : null;
    await exerciseRegistry({ db, storage, python, token, url, created, expiryCore });
  }
} finally {await mf.dispose(); await storage.close();}
