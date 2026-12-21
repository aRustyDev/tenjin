// Isolated SDK → Gateway → private Core. No artifact, dispatch or external binding.
import { readFileSync } from 'node:fs';
import { pathToFileURL,fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';

const {Miniflare}=await import(process.env.MINIFLARE_MODULE ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare');
const root=fileURLToPath(new URL('../..',import.meta.url));
const read=path=>readFileSync(root+'/'+path,'utf8');
const worker=(name,paths,env)=>({config:{name,compatibilityDate:'2026-12-06',manifest:{
  mainModule:paths[0],modules:Object.fromEntries(paths.map(p=>[p,{type:'esm',contents:read(p)}]))},env}});
const mf=new Miniflare({host:'127.0.0.1',workers:[
  worker('gateway',['workers/gateway/index.mjs','workers/observability.mjs'],{CORE:{type:'worker',worker:'core'}}),
  worker('core',['workers/core/index.mjs','workers/observability.mjs','workers/core/tracking.mjs','workers/core/registry.mjs',
    'workers/core/artifacts.mjs','workers/artifacts/grant.mjs'],{DB:{type:'d1',id:'lifecycle'},SEARCH_CURSOR_KEY:{type:'text',value:'a'.repeat(64)}}),
]});
try {
  const db=await mf.getD1Database('DB','core');
  for (const p of ['schema','tracking','artifacts','registry','migrations/0004_local_transactions',
      'migrations/0005_lineage','migrations/0016_experiment_lifecycle','migrations/0018_run_lifecycle']) {
    const sql=read('workers/core/'+p+'.sql').replace(/^--.*$/gm,'');
    for(const statement of sql.match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g) || [])
      if(statement.trim()) await db.prepare(statement).run();
  }
  const token=crypto.randomUUID();
  const digest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))).toString('hex');
  await db.prepare("INSERT INTO credentials VALUES ('fixture',?,0,unixepoch()+300)").bind(digest).run();
  await db.prepare("INSERT INTO experiments VALUES ('ex','example')").run();
  for (const action of ['read','write']) await db.prepare("INSERT INTO permissions VALUES ('fixture','ex',?)").bind(action).run();
  const child=spawn(process.env.PYTHON||'python3',['-B',root+'/tests/t02/run_lifecycle_sdk.py'],{stdio:'inherit',
    env:{PATH:process.env.PATH,TENJIN_URL:(await mf.ready).toString(),MLFLOW_TRACKING_TOKEN:token,
      MLFLOW_DISABLE_AGENT_HINT:'1',MLFLOW_ENABLE_TELEMETRY:'false',MLFLOW_HTTP_REQUEST_MAX_RETRIES:'0',NO_PROXY:'127.0.0.1,localhost'}});
  assert.equal((await once(child,'exit'))[0],0);
  const gateway=await mf.getWorker('gateway');
  const call=(path,body,method='POST')=>gateway.fetch(new Request('http://localhost/api/2.0/mlflow/'+path,
    {method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)}));
  assert.equal((await call('runs/create',{experiment_id:'ex',run_name:'one',tags:[{key:'mlflow.runName',value:'other'}]})).status,400);
  assert.equal((await db.prepare("SELECT count(*) n FROM tracking_search WHERE tracking_search MATCH 'tagrename OR batchrename OR recreated'").first()).n,0);
  assert.equal((await db.prepare("SELECT count(*) n FROM tracking_search WHERE tracking_search MATCH 'renamed'").first()).n,2);
  const {run_id}=await db.prepare('SELECT run_id FROM runs').first();
  const {model_id}=await db.prepare("SELECT model_id FROM logged_models WHERE name='classifier'").first();
  const model='logged-models/'+model_id;
  const deleted=await db.prepare("SELECT model_id FROM logged_models WHERE name='other'").first();
  assert.equal((await call('logged-models/'+deleted.model_id+'?allow_deleted=true',undefined,'GET')).status,200);
  assert.equal((await db.prepare('SELECT count(*) n FROM run_metrics').first()).n,1);
  assert.equal((await db.prepare('SELECT count(*) n FROM run_batch').first()).n,0);
  assert.equal((await db.prepare("SELECT count(*) n FROM tracking_search WHERE tracking_search MATCH 'needle'").first()).n,0);
  assert.equal((await call(model+'/tags',{tags:[{key:'mlflow.modelVersions',value:'forged'}]},'PATCH')).status,400);
  assert.equal((await call(model+'/params',{model_id:'m-wrong',params:[{key:'x',value:'y'}]})).status,400);
  await db.prepare("INSERT INTO artifact_uploads(upload_id,experiment_id,run_id,path,object_key,num_parts,state) VALUES ('u','ex',?,?,'key',1,'available')")
    .bind(run_id,'models/'+model_id+'/artifacts/file').run();
  await db.prepare("INSERT INTO registered_models VALUES ('pinned',1,'fixture')").run();
  const pin=version=>db.prepare("INSERT INTO model_versions (name,version,run_id,source,directory,created_at,actor_id,model_id) VALUES ('pinned',?,?,?,?,1,'fixture',?)")
    .bind(version,run_id,'models:/'+model_id,'models/'+model_id+'/artifacts',model_id).run();
  await pin(1);
  assert.equal((await call(model,{model_id},'DELETE')).status,400);
  const tags=async()=> (await (await call(model,undefined,'GET')).json()).model.info.tags;
  assert.ok(!(await tags()).find(t=>t.key==='mlflow.modelVersions'));
  await db.prepare("INSERT INTO model_permissions VALUES ('fixture','pinned','read')").run();
  assert.deepEqual(JSON.parse((await tags()).find(t=>t.key==='mlflow.modelVersions').value),[{name:'pinned',version:'1'}]);
  await db.prepare("UPDATE experiment_lifecycle SET lifecycle_stage='deleted' WHERE experiment_id='ex'").run();
  assert.equal((await call(model,undefined,'GET')).status,200);
  assert.deepEqual((await (await call('logged-models/search',{experiment_ids:['ex']})).json()).models,[]);
  await assert.rejects(pin(2),/source run deleted/);
  assert.equal((await call('runs/restore',{run_id})).status,403);
  for (const [path,body] of [
    ['log-parameter',{key:'after-delete',value:'reject'}],
    ['log-metric',{key:'after-delete',value:1,timestamp:10,step:1}],
    ['set-tag',{key:'after-delete',value:'reject'}],
    ['delete-tag',{key:'mlflow.runName'}],
    ['update',{run_name:'forbidden'}],
    ['log-inputs',{datasets:[]}],
    ['outputs',{models:[{model_id,step:1}]}],
  ]) assert.equal((await call('runs/'+path,{run_id,...body})).status,403,path);
  assert.equal((await call('logged-models',{experiment_id:'ex',source_run_id:run_id,name:'late'})).status,403);
  assert.equal((await call('runs/log-batch',{run_id,tags:[{key:'late',value:'no'}]})).status,403);
  assert.equal((await call(model+'/tags',{tags:[{key:'late',value:'no'}]},'PATCH')).status,403);
  assert.deepEqual((await (await call('runs/search',{experiment_ids:['ex']})).json()).runs,[]);
  await db.prepare("UPDATE experiment_lifecycle SET lifecycle_stage='active' WHERE experiment_id='ex'").run();
  assert.equal((await call('runs/log-parameter',{run_id,key:'after-delete',value:'restored'})).status,200);
  assert.equal((await call('runs/delete',{run_id})).status,200);
  await db.prepare("UPDATE experiment_lifecycle SET lifecycle_stage='deleted' WHERE experiment_id='ex'").run();
  await db.prepare("UPDATE experiment_lifecycle SET lifecycle_stage='active' WHERE experiment_id='ex'").run();
  assert.equal((await call('runs/log-parameter',{run_id,key:'still-deleted',value:'reject'})).status,403);
  assert.equal((await call(model,undefined,'GET')).status,200);
  assert.deepEqual((await (await call('logged-models/search',{experiment_ids:['ex']})).json()).models,[]);
  await assert.rejects(pin(2),/source run deleted/);
  assert.equal((await call('runs/restore',{run_id})).status,200);
  const snapshot=()=>db.prepare('SELECT * FROM runs_with_state WHERE run_id=?').bind(run_id).first();
  const before=await snapshot();
  for (const action of ['read','write']) {
    await db.prepare("DELETE FROM permissions WHERE experiment_id='ex' AND action=?").bind(action).run();
    const denied=await call('runs/update',{run_id,run_name:'denied',status:'RUNNING'});
    assert.equal(denied.status,403);
    assert.deepEqual(await denied.json(),{error_code:'PERMISSION_DENIED',message:'Permission denied'});
    assert.deepEqual(await snapshot(),before);
    assert.equal((await db.prepare("SELECT count(*) n FROM tracking_search WHERE tracking_search MATCH 'denied'").first()).n,0);
    await db.prepare("INSERT INTO permissions VALUES ('fixture','ex',?)").bind(action).run();
  }
  assert.equal((await db.prepare('SELECT count(*) n FROM run_update').first()).n,0);
  await db.prepare("DELETE FROM permissions WHERE experiment_id='ex'").run();
  assert.equal((await call('runs/update',{run_id,run_name:'no'})).status,403);
  assert.equal((await call(model,undefined,'GET')).status,404);
  assert.deepEqual((await (await call('logged-models/search',{experiment_ids:['ex']})).json()).models,[]);
  assert.equal((await db.prepare('SELECT count(*) n FROM webhook_deliveries').first()).n,0);
  console.log('PASS deleted sources, live pin guard, scoped versions, withdrawn grants and no delivery');
} finally {await mf.dispose();}
