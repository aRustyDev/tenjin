import {readFileSync} from 'node:fs';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';
const {Miniflare}=await import(process.env.MINIFLARE_MODULE ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare');
const root=fileURLToPath(new URL('../..',import.meta.url));
const file=p=>({type:'esm',contents:readFileSync(root+'/'+p,'utf8')});
// Inject revocation between the logged-model read and version association query.
const tracking=file('workers/core/tracking.mjs');
const marker='const versions = (await db.prepare(`SELECT v.name,v.version';
assert.ok(tracking.contents.includes(marker));
tracking.contents=tracking.contents.replace(marker, `if (request.headers.get('x-test-revoke') === '1') await db.prepare("UPDATE credentials SET revoked=1 WHERE id='fixture'").run();
      ` + marker);
const mf=new Miniflare({workers:[
 {config:{name:'gateway',compatibilityDate:'2026-12-06',manifest:{mainModule:'workers/gateway/index.mjs',modules:{'workers/observability.mjs':file('workers/observability.mjs'),'workers/gateway/index.mjs':file('workers/gateway/index.mjs')}},env:{CORE:{type:'worker',worker:'core'}}}},
 {config:{name:'core',compatibilityDate:'2026-12-06',manifest:{mainModule:'workers/core/index.mjs',modules:Object.fromEntries(['workers/core/index.mjs','workers/observability.mjs','workers/core/tracking.mjs','workers/core/registry.mjs','workers/core/artifacts.mjs','workers/artifacts/grant.mjs'].map(p=>[p,p==='workers/core/tracking.mjs' ? tracking : file(p)]))},env:{DB:{type:'d1',id:'lineage'}}}},
]});
try {
 const db=await mf.getD1Database('DB','core');
 for(const p of ['schema.sql','tracking.sql','artifacts.sql','registry.sql','migrations/0004_local_transactions.sql','migrations/0005_lineage.sql']) {
  const sql=readFileSync(root+'/workers/core/'+p,'utf8').replace(/^--.*$/gm,'');
  for(const statement of sql.match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g) || []) if(statement.trim()) await db.prepare(statement).run();
 }
 const token='synthetic-local-token-12345';
 const digest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))).toString('hex');
 await db.prepare("INSERT INTO credentials VALUES ('fixture',?,0,unixepoch()+300)").bind(digest).run();
 await db.prepare("INSERT INTO experiments VALUES ('ex','example')").run();
 await db.prepare("INSERT INTO runs VALUES ('run','ex','user',1,'run')").run();
 for(const action of ['read','write']) {
  await db.prepare('INSERT INTO permissions VALUES (?,?,?)').bind('fixture','ex',action).run();
  await db.prepare('INSERT INTO model_permissions VALUES (?,?,?)').bind('fixture','model',action).run();
 }
 const url=(await mf.ready).toString();
 const child=spawn(process.env.PYTHON || 'python3',[root+'/tests/t02/lineage_sdk.py'],{env:{PATH:process.env.PATH,TENJIN_URL:url,MLFLOW_TRACKING_TOKEN:token,MLFLOW_DISABLE_AGENT_HINT:'1',MLFLOW_HTTP_REQUEST_MAX_RETRIES:'0'},stdio:['pipe','pipe','inherit']});
 let seed;
 const lines=createInterface({input:child.stdout});
 lines.on('line',line=>{console.log(line); if(line.startsWith('SEED ')) seed=line.slice(5)});
 await new Promise((resolve,reject)=>{lines.on('line',async line=>{if(line.startsWith('SEED ')){try {await db.prepare("INSERT INTO artifact_uploads(upload_id,experiment_id,run_id,path,object_key,num_parts,state) VALUES ('u','ex','run',?,'key',1,'available')").bind(`models/${seed}/artifacts/file`).run(); child.stdin.end('ready\n');resolve()}catch(e){reject(e)}}}); child.on('error',reject); child.on('exit',code=>{if(code) reject(Error('SDK exited '+code))})});
 await new Promise((resolve,reject)=>child.on('exit',code=>code===0?resolve():reject(Error('SDK exited '+code))));
 assert.equal((await db.prepare('SELECT count(*) n FROM model_version_files').first()).n,2);
 const gateway=await mf.getWorker('gateway');
 const call=(route,body,t=token)=>gateway.fetch(new Request('http://localhost/api/2.0/mlflow/'+route,{method:'POST',headers:{authorization:'Bearer '+t,'content-type':'application/json'},body:JSON.stringify(body)}));
 let response=await call('model-versions/create',{name:'model',source:`models:/${seed}`,model_id:'m-wrong',run_id:'run'});
 assert.equal(response.status,400);
 assert.equal((await db.prepare('SELECT count(*) n FROM model_versions').first()).n,2);
 response=await call('runs/outputs',{run_id:'run',models:[{model_id:seed,step:1},{model_id:'missing',step:1}]});
 assert.equal(response.status,400);
 assert.equal((await db.prepare('SELECT count(*) n FROM run_model_outputs').first()).n,1);
 const good={dataset:{name:'valid',digest:'z',source_type:'code',source:'{}'},tags:[]};
 for (const bad of [
  {dataset:{digest:'z',source_type:'code',source:'{}'}},
  {dataset:{name:'bad',digest:'z',source:'{}'}},
  {dataset:{name:'bad',digest:'z',source_type:'code'}},
  {dataset:{name:'bad',digest:'z',source_type:'code',source:'{}'},tags:[{key:'k'}]},
  {dataset:{name:'bad',digest:'z',source_type:'code',source:'{}',unexpected:'x'}},
  {dataset:{name:'bad',digest:'z',source_type:'code',source:'{}'},tags:[{key:'k',value:'v',unexpected:'x'}]},
  {dataset:{name:'bad',digest:'z',source_type:'code',source:'{}'},unexpected:'x'},
 ]) {
  response=await call('runs/log-inputs',{run_id:'run',datasets:[good,bad]});
  assert.equal(response.status,400);
  assert.equal((await db.prepare("SELECT count(*) n FROM run_dataset_inputs WHERE name='valid'").first()).n,0);
 }
 // Re-read through the stock SDK after all malformed inputs were rejected.
 const verify=spawn(process.env.PYTHON || 'python3',['-c',`import os
from mlflow import MlflowClient
r=MlflowClient(tracking_uri=os.environ['TENJIN_URL']).get_run('run')
assert len(r.inputs.dataset_inputs)==2`],{env:{PATH:process.env.PATH,TENJIN_URL:url,MLFLOW_TRACKING_TOKEN:token,MLFLOW_DISABLE_AGENT_HINT:'1'},stdio:'inherit'});
 await new Promise((resolve,reject)=>{verify.on('error',reject);verify.on('exit',code=>code===0?resolve():reject(Error('SDK verification exit '+code)))});
 // The fixture-only proxy revokes the identity between the two SELECTs.
 const core=await mf.getWorker('core');
 response=await core.fetch(new Request(`http://localhost/api/2.0/mlflow/logged-models/${seed}`,{headers:{authorization:'Bearer '+token,'x-test-revoke':'1'}}));
 assert.equal(response.status,403);
 assert.equal((await response.json()).error_code,'PERMISSION_DENIED');
 await db.prepare("UPDATE credentials SET revoked=0,expires_at=unixepoch()-1 WHERE id='fixture'").run();
 response=await call('runs/outputs',{run_id:'run',models:[{model_id:seed,step:2}]});
 assert.equal(response.status,403);
 await db.prepare("UPDATE credentials SET expires_at=unixepoch()+300,revoked=1 WHERE id='fixture'").run();
 response=await call('runs/log-inputs',{run_id:'run',datasets:[{dataset:{name:'other',digest:'other'}}]});
 assert.equal(response.status,403);
 console.log('PASS mismatch, input validation and retry, authorization race, transactional batch, expired and revoked credentials');
} finally {await mf.dispose()}
