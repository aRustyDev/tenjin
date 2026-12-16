// Run only with a disposable D1 target. This module has no sender or R2 bindings.
import assert from 'node:assert/strict';
import {readFileSync,openSync,writeFileSync,closeSync,realpathSync} from 'node:fs';
import {isAbsolute,dirname,join,basename,relative} from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {startBinding,assertFaultFixturesAbsent} from './binding.mjs';
const root=fileURLToPath(new URL('../..',import.meta.url)).replace(/\/$/,'');
const credentials=await import('./credentials.mjs');
const mode=process.env.TENJIN_D1_MODE || 'local';
const target=mode==='remote' ? JSON.parse(readFileSync(process.env.TENJIN_D1_TARGET)) : undefined;
// Remote round trips can exceed the five-minute local default. Revocation and
// grant removal still run immediately on exit, and recovery uses the journal.
const fixture=credentials.prepareFixture(mode==='remote' ? {lifetimeSeconds:900} : {});
let installed=false, trigger=false, faultTable=false, runId;
let journal;
if (mode==='remote') {
  const path=process.env.TENJIN_D1_JOURNAL;
  if(!path || !isAbsolute(path)) throw Error('new private journal outside checkout required');
  const checked=join(realpathSync(dirname(path)),basename(path));
  const rel=relative(realpathSync(root),checked);
  if(!rel.startsWith('../') && rel !== '..') throw Error('new private journal outside checkout required');
  try {journal=openSync(checked,'wx',0o600); writeFileSync(journal,JSON.stringify({state:'installing',...credentials.recoveryHandle(fixture)})+'\n');}
  catch(error) {if(journal!==undefined) closeSync(journal); throw error;}
}
const record=state=>{if(journal!==undefined) writeFileSync(journal,JSON.stringify({state})+'\n');};
let h;
try {h=await startBinding({mode,target,configPath:process.env.TENJIN_D1_CONFIG,token:process.env.CLOUDFLARE_API_TOKEN});}
catch(error) {if(journal!==undefined) closeSync(journal); throw error;}
const call=async(path,body,token=fixture.token)=>h.gateway.fetch(new Request(`http://localhost/api/2.0/mlflow/${path}`,{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify(body)}));
try {
  if(mode==='local') {
    const manifest=JSON.parse(readFileSync(`${root}/scripts/t02-d1/manifest.json`));
    for(const path of [...manifest.fresh,...manifest.lineage]) {
      const sql=readFileSync(`${root}/${path}`,'utf8').replace(/^--.*$/gm,'');
      for(const statement of sql.match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g)||[]) if(statement.trim()) await h.db.prepare(statement).run();
    }
  }
  await assertFaultFixturesAbsent(h.db);
  assert.equal((await h.db.prepare('SELECT count(*) AS n FROM webhook_subscriptions WHERE enabled=1').first()).n,0);
  installed=true;
  await credentials.install(h.db,fixture);
  assert.equal(await credentials.verify(h.db,fixture),true);
  const created=await call('experiments/create',{name:fixture.experiment_name});
  assert.equal(created.status,200);
  const experimentId=(await created.json()).experiment_id;
  await credentials.scopeExperiment(h.db,fixture,experimentId);
  assert.equal(await credentials.verify(h.db,fixture,{experimentId}),true);
  const run=await call('runs/create',{experiment_id:experimentId,run_name:'synthetic'});
  assert.equal(run.status,200);
  runId=(await run.json()).run.info.run_id;
  // Destination-free revisions exercise the transactional outbox only. This
  // binding has no sender, receiver, queue, or R2 service.
  await h.db.prepare(`INSERT INTO webhook_subscriptions VALUES
    ('active',1,'registered_model.created',1),
    ('disabled',1,'registered_model.created',1),
    ('disabled',2,'registered_model.created',0),
    ('other',1,'model_version.created',1)`).run();
  const snapshot=async()=>Promise.all(['registered_models','registry_search','registry_audit','registry_events','webhook_deliveries'].map(async table => (await h.db.prepare('SELECT count(*) n FROM '+table).first()).n));
  const original=await snapshot();
  trigger=true;
  await h.db.prepare("CREATE TRIGGER t02_witness_fail AFTER INSERT ON webhook_deliveries BEGIN SELECT RAISE(ABORT,'injected delivery failure'); END").run();
  assert.equal((await call('registered-models/create',{name:fixture.model_name})).status,503);
  assert.deepEqual(await snapshot(),original);
  await h.db.prepare('DROP TRIGGER t02_witness_fail').run(); trigger=false;
  const model=await call('registered-models/create',{name:fixture.model_name});
  assert.equal(model.status,200);
  const deliveries=async()=> (await h.db.prepare('SELECT event_id,subscription_id,subscription_revision,state FROM webhook_deliveries').all()).results;
  const pending=await deliveries();
  assert.equal(pending.length,1);
  assert.ok(pending[0].event_id);
  assert.deepEqual({...pending[0],event_id:'event'}, {event_id:'event',subscription_id:'active',subscription_revision:1,state:'pending'});
  await h.db.prepare("INSERT INTO webhook_subscriptions VALUES ('active',2,'registered_model.created',0)").run();
  assert.equal((await call('registered-models/create',{name:fixture.model_name})).status,400);
  assert.deepEqual(await deliveries(),pending);
  await h.db.prepare('DELETE FROM webhook_deliveries').run();
  await h.db.prepare('DELETE FROM webhook_subscriptions').run();
  assert.equal((await h.db.prepare('SELECT count(*) n FROM webhook_subscriptions WHERE enabled=1').first()).n,0);
  const denied=await call('registered-models/create',{name:fixture.model_name+'-neighbor'});
  assert.equal(denied.status,403);
  for (const path of ['model/file','lost/file']) await h.db.prepare("INSERT INTO artifact_uploads(upload_id,experiment_id,run_id,path,object_key,num_parts,state) VALUES (?,?,?,?,?,1,'available')").bind(path,experimentId,runId,path,'synthetic-'+path).run();
  const createVersion=source=>call('model-versions/create',{name:fixture.model_name,source,run_id:runId});
  const source=`runs:/${runId}/model`;
  const versions=await Promise.all([createVersion(source),createVersion(source),createVersion(source)]);
  assert.deepEqual(versions.map(v=>v.status),[200,200,200]);
  assert.deepEqual((await h.db.prepare('SELECT version FROM model_versions WHERE name=? ORDER BY version').bind(fixture.model_name).all()).results.map(r=>r.version),[1,2,3]);
  for(const version of ['1','2']) assert.equal((await call('registered-models/alias',{name:fixture.model_name,alias:'champion',version})).status,200);
  assert.equal((await h.db.prepare('SELECT version FROM model_aliases WHERE name=? AND alias=?').bind(fixture.model_name,'champion').first()).version,2);
  faultTable=true; await h.db.prepare('CREATE TABLE t02_fault_attempts(n INTEGER NOT NULL)').run();
  await h.db.prepare('INSERT INTO t02_fault_attempts VALUES (0)').run();
  const lostSDK=`import os
from mlflow import MlflowClient
from mlflow.exceptions import MlflowException
c=MlflowClient(tracking_uri=os.environ['TENJIN_URL'],registry_uri=os.environ['TENJIN_URL'])
try:
 c.create_model_version(os.environ['TENJIN_MODEL'],os.environ['TENJIN_SOURCE'],run_id=os.environ['TENJIN_RUN'],await_creation_for=0)
except MlflowException:
 print('PASS stock SDK lost create response')
else:
 raise AssertionError('create unexpectedly succeeded')`;
  const lostChild=spawn(process.env.PYTHON || 'python3',['-c',lostSDK],{stdio:'inherit',env:{PATH:process.env.PATH,TENJIN_URL:h.url,TENJIN_MODEL:fixture.model_name,TENJIN_RUN:runId,TENJIN_SOURCE:`runs:/${runId}/lost`,MLFLOW_TRACKING_TOKEN:fixture.token,MLFLOW_DISABLE_AGENT_HINT:'1',MLFLOW_HTTP_REQUEST_MAX_RETRIES:'1',MLFLOW_HTTP_REQUEST_BACKOFF_FACTOR:'0',MLFLOW_HTTP_REQUEST_TIMEOUT:'3'}});
  assert.equal(await new Promise((resolve,reject)=>{lostChild.on('error',reject);lostChild.on('exit',resolve)}),0);
  assert.equal((await h.db.prepare('SELECT n FROM t02_fault_attempts').first()).n,1);
  assert.equal((await h.db.prepare('SELECT count(*) n FROM model_versions WHERE name=? AND source=?').bind(fixture.model_name,`runs:/${runId}/lost`).first()).n,1);
  const state=async()=>({events:await h.db.prepare('SELECT count(*) n FROM registry_events').first(),audit:await h.db.prepare('SELECT count(*) n FROM registry_audit').first(),index:await h.db.prepare("SELECT count(*) n FROM registry_search WHERE registry_search MATCH 'test'").first(),aliases:await h.db.prepare('SELECT count(*) n FROM model_aliases WHERE name=?').bind(fixture.model_name).first()});
  const before=await state();
  trigger=true;
  await h.db.prepare("CREATE TRIGGER t02_witness_fail BEFORE INSERT ON registry_events BEGIN SELECT RAISE(ABORT,'injected failure'); END").run();
  const failed=await call('registered-models/alias',{name:fixture.model_name,alias:'test',version:'1'});
  assert.equal(failed.status,503);
  assert.equal((await h.db.prepare("SELECT count(*) n FROM model_aliases WHERE name=? AND alias='test'").bind(fixture.model_name).first()).n,0);
  await h.db.prepare('DROP TRIGGER t02_witness_fail').run(); trigger=false;
  assert.deepEqual(await state(),before);
  const input={run_id:runId,key:'k',value:'v'};
  assert.equal((await call('runs/log-parameter',input)).status,200);
  assert.equal((await call('runs/log-parameter',input)).status,200);
  assert.equal((await call('runs/log-parameter',{...input,value:'other'})).status,400);
  const metric={run_id:runId,key:'accuracy',value:0.5,timestamp:1,step:0};
  assert.equal((await call('runs/log-metric',metric)).status,200);
  assert.equal((await call('runs/log-metric',metric)).status,200);
  assert.equal((await h.db.prepare('SELECT count(*) n FROM run_metrics WHERE run_id=?').bind(runId).first()).n,1);
  const sdk=`import os
from mlflow import MlflowClient
from mlflow.entities import Dataset, DatasetInput, LoggedModelOutput
c=MlflowClient(tracking_uri=os.environ['TENJIN_URL'])
r=os.environ['TENJIN_RUN']
d=Dataset('t01-dataset','12345678','code','{}')
c.log_inputs(r,datasets=[DatasetInput(d,[])])
m=c.create_logged_model(os.environ['TENJIN_EXPERIMENT'],name='synthetic',source_run_id=r)
print('SEED '+m.model_id,flush=True)
assert input()=='ready'
v=c.create_model_version(os.environ['TENJIN_MODEL'],f'models:/{m.model_id}',run_id=r,model_id=m.model_id,await_creation_for=0)
assert c.get_model_version(os.environ['TENJIN_MODEL'],v.version).source==f'models:/{m.model_id}'
c.log_outputs(r,[LoggedModelOutput(m.model_id,0)])
reread=c.get_run(r)
import json
with open(os.environ['TENJIN_ORACLE']) as f: expected=json.load(f)
assert expected['dataset']['name']==reread.inputs.dataset_inputs[0].dataset.name
assert expected['dataset']['digest']==reread.inputs.dataset_inputs[0].dataset.digest
assert expected['run']['dataset_input']=='dataset' and expected['run']['model_output']=='logged-model'
assert expected['logged_model']['source_run']=='run'
assert expected['registry_version']['source_kind']=='models-uri' and expected['registry_version']['model_link_passed']
assert reread.outputs.model_outputs[0].model_id==m.model_id
assert c.get_logged_model(m.model_id).source_run_id==r
import requests
raw=requests.get(os.environ['TENJIN_URL'].rstrip('/')+'/api/2.0/mlflow/model-versions/get',params={'name':os.environ['TENJIN_MODEL'],'version':v.version},headers={'authorization':'Bearer '+os.environ['MLFLOW_TRACKING_TOKEN']},timeout=10).json()['model_version']
assert raw['source']==v.source and raw['run_id']==r and 'model_id' not in raw
print('PASS stock SDK dataset and run lineage')`;
  const child=spawn(process.env.PYTHON || 'python3',['-c',sdk],{stdio:['pipe','pipe','inherit'],env:{PATH:process.env.PATH,TENJIN_URL:h.url,TENJIN_RUN:runId,TENJIN_EXPERIMENT:experimentId,TENJIN_MODEL:fixture.model_name,TENJIN_ORACLE:`${root}/docs/fixtures/t01/lineage.json`,MLFLOW_TRACKING_TOKEN:fixture.token,MLFLOW_DISABLE_AGENT_HINT:'1',MLFLOW_HTTP_REQUEST_MAX_RETRIES:'0'}});
  const childExit=new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',resolve)});
  const lines=createInterface({input:child.stdout});
  let seeded=false;
  try {for await (const line of lines) {
    if(line.startsWith('SEED ')) {
      const modelId=line.slice(5);
      await h.db.prepare("INSERT INTO artifact_uploads(upload_id,experiment_id,run_id,path,object_key,num_parts,state) VALUES (?,?,?,?,?,1,'available')").bind('logged-'+modelId,experimentId,runId,`models/${modelId}/artifacts/file`,'synthetic-'+modelId).run();
      child.stdin.end('ready\n'); seeded=true;
    } else console.log(line);
  }
  assert.equal(await childExit,0);
  assert.equal(seeded,true);
  } finally {lines.close(); if(child.exitCode===null && child.signalCode===null) {child.stdin.destroy(); child.kill();} await childExit.catch(()=>{});}
  const hits=async()=> (await h.db.prepare(`SELECT count(*) n FROM registry_search f JOIN model_permissions p ON p.name=f.name AND p.action='read' JOIN credentials c ON c.id=p.credential_id WHERE registry_search MATCH ? AND c.id=? AND c.revoked=0 AND c.expires_at>unixepoch()`).bind('"'+fixture.model_name+'"',fixture.credential_id).first()).n;
  assert.equal(await hits(),1);
  await h.db.prepare("DELETE FROM model_permissions WHERE credential_id=? AND action='read'").bind(fixture.credential_id).run();
  assert.equal(await hits(),0);
  assert.equal((await h.db.prepare('SELECT count(*) n FROM registry_search WHERE name=?').bind(fixture.model_name).first()).n,1);
  console.log('PASS delivery rollback, unsent revision pinning, alias reassignment, raw lineage and scoped search withdrawal');
  console.log('PASS isolated Gateway/Core authorization, concurrent version allocation, lost response, rollback and parameter retries');
} finally {
  try {if(trigger) await h.db.prepare('DROP TRIGGER IF EXISTS t02_witness_fail').run(); if(faultTable) await h.db.prepare('DROP TABLE IF EXISTS t02_fault_attempts').run(); await assertFaultFixturesAbsent(h.db);}
  finally {try {if(installed) {await credentials.revoke(h.db,fixture); assert.equal(await credentials.verifyRevoked(h.db,fixture),true); if(runId) assert.equal((await call('runs/log-parameter',{run_id:runId,key:'post-revoke',value:'x'})).status,403); record('credential-revoked');}} finally {try {await h.dispose();} finally {if(journal!==undefined) closeSync(journal);}}}
}
