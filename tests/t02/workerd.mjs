import { readFileSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
const moduleName = process.env.MINIFLARE_MODULE ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare';
const { Miniflare } = await import(moduleName);
const root = fileURLToPath(new URL('../..', import.meta.url));
const file = path => ({type:'esm',contents:readFileSync(root+'/'+path,'utf8')});
const mf = new Miniflare({workers:[
  {config:{name:'gateway',compatibilityDate:'2026-12-06',manifest:{mainModule:'workers/gateway/index.mjs',modules:{'workers/gateway/index.mjs':file('workers/gateway/index.mjs')}},env:{CORE:{type:'worker',worker:'fault'}}}},
  {config:{name:'fault',compatibilityDate:'2026-12-06',manifest:{mainModule:'fault.mjs',modules:{'fault.mjs':{type:'esm',contents:`export default {async fetch(request,env) { const copy=request.clone(); const data=request.method==='POST' ? await copy.json().catch(()=>({})) : {}; if (data.name==='lost-response' || data.source==='runs:/run/lost') await env.DB.prepare('UPDATE fault_counter SET count=count+1').run(); const result=await env.CORE.fetch(request); if (data.name==='lost-response' || data.source==='runs:/run/lost') throw Error('response lost after commit'); return result; }}`}}},env:{CORE:{type:'worker',worker:'core'},DB:{type:'d1',id:'t02'}}}},
  {config:{name:'core',compatibilityDate:'2026-12-06',manifest:{mainModule:'workers/core/index.mjs',modules:Object.fromEntries(['workers/core/index.mjs','workers/core/tracking.mjs','workers/core/registry.mjs','workers/core/artifacts.mjs','workers/artifacts/grant.mjs'].map(p=>[p,file(p)]))},env:{DB:{type:'d1',id:'t02'}}}},
]});
try {
  const db=await mf.getD1Database('DB','core');
  async function execute(path) {
    const sql=readFileSync(root+'/'+path,'utf8').replace(/^--.*$/gm,'');
    const statements=sql.match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g) || [];
    for(const statement of statements) if(statement.trim()) await db.prepare(statement).run();
  }
  for(const path of ['workers/core/schema.sql','workers/core/tracking.sql','workers/core/artifacts.sql','workers/core/registry.sql','workers/core/migrations/0004_local_transactions.sql']) await execute(path);
  await db.prepare('CREATE TABLE fault_counter(count INTEGER NOT NULL)').run();
  await db.prepare('INSERT INTO fault_counter VALUES (0)').run();
  const token='synthetic-local-token-12345';
  const digest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))).toString('hex');
  await db.prepare("INSERT INTO credentials VALUES ('fixture',?,0,unixepoch()+300)").bind(digest).run();
  await db.prepare("INSERT INTO experiments VALUES ('ex','example')").run();
  await db.prepare("INSERT INTO runs VALUES ('run','ex','user',1,'run')").run();
  for(const action of ['read','write']) {
    await db.prepare('INSERT INTO permissions VALUES (?,?,?)').bind('fixture','ex',action).run();
    await db.prepare('INSERT INTO model_permissions VALUES (?,?,?)').bind('fixture','model',action).run();
  }
  await db.prepare("INSERT INTO model_permissions VALUES ('fixture','lost-response','write')").run();
  await db.prepare("INSERT INTO artifact_uploads(upload_id,experiment_id,run_id,path,object_key,num_parts,state) VALUES ('u','ex','run','model/file','key',1,'available')").run();
  const gateway=await mf.getWorker('gateway');
  async function call(route,body,credential=token) {
    return gateway.fetch(new Request('http://localhost/api/2.0/mlflow/'+route,{method:'POST',headers:{authorization:'Bearer '+credential,'content-type':'application/json'},body:JSON.stringify(body)}));
  }
  const count=async(table)=>Number((await db.prepare(`SELECT count(*) AS n FROM ${table}`).first()).n);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM tracking_search WHERE tracking_search MATCH 'example'").first()).n,1);
  assert.equal((await call('runs/set-tag',{run_id:'run',key:'region',value:'north'})).status,200);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM tracking_search WHERE tracking_search MATCH 'north'").first()).n,1);
  assert.equal((await call('runs/set-tag',{run_id:'run',key:'region',value:'south'})).status,200);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM tracking_search WHERE tracking_search MATCH 'north'").first()).n,0);
  // Drop the synthetic FTS target to force a projection failure at the trigger.
  await db.prepare('DROP TABLE registry_search').run();
  assert.equal((await call('registered-models/create',{name:'model'})).status,503);
  assert.equal(await count('registered_models'),0);
  assert.equal(await count('registry_events'),0);
  await db.prepare('CREATE VIRTUAL TABLE registry_search USING fts5(name, aliases)').run();
  assert.equal((await call('registered-models/create',{name:'model'})).status,200);
  assert.equal(await count('registry_events'),1);
  assert.deepEqual((await db.prepare('SELECT actor_id,action FROM registry_audit').all()).results,[{actor_id:'fixture',action:'registered_model.created'}]);
  const url=(await mf.ready).toString();
  const child=spawn(process.env.PYTHON || '/private/tmp/tenjin-p01-venv/bin/python',[root+'/tests/t02/lost_create.py'],{stdio:'inherit',env:{PATH:process.env.PATH,TENJIN_URL:url,MLFLOW_TRACKING_TOKEN:token,MLFLOW_DISABLE_AGENT_HINT:'1'}});
  assert.equal(await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',resolve)}),0);
  assert.equal((await db.prepare('SELECT count FROM fault_counter').first()).count,1);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM registered_models WHERE name='lost-response'").first()).n,1);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM registry_events WHERE json_extract(payload,'$.name')='lost-response'").first()).n,1);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM registry_search WHERE registry_search MATCH 'model'").first()).n,1);
  await db.prepare("INSERT INTO webhook_subscriptions VALUES ('a',1,'model_version.created',1),('b',1,'model_version.created',1),('c',1,'model_version.created',0)").run();
  const source='runs:/run/model';
  const create=()=>call('model-versions/create',{name:'model',source,run_id:'run'});
  const versions=await Promise.all([create(),create(),create()]);
  assert.deepEqual(versions.map(r=>r.status),[200,200,200]);
  assert.deepEqual((await db.prepare('SELECT version FROM model_versions ORDER BY version').all()).results.map(x=>x.version),[1,2,3]);
  assert.equal(await count('model_version_files'),3);
  assert.equal(await count('webhook_deliveries'),6);
  await db.prepare("INSERT INTO webhook_subscriptions VALUES ('a',2,'model_version.created',0)").run();
  await create();
  assert.equal(await count('webhook_deliveries'),7);
  await db.prepare("CREATE TRIGGER fixture_fail BEFORE INSERT ON webhook_deliveries BEGIN SELECT RAISE(ABORT,'injected failure'); END").run();
  const before=await Promise.all(['model_versions','model_version_files','registry_events','webhook_deliveries','registry_audit'].map(count));
  assert.equal((await create()).status,503);
  assert.deepEqual(await Promise.all(['model_versions','model_version_files','registry_events','webhook_deliveries','registry_audit'].map(count)),before);
  await db.prepare('DROP TRIGGER fixture_fail').run();
  for(const version of [1,2]) assert.equal((await call('registered-models/alias',{name:'model',alias:'champion',version:String(version)})).status,200);
  assert.equal((await db.prepare("SELECT version FROM model_aliases WHERE alias='champion'").first()).version,2);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM registry_search WHERE registry_search MATCH 'champion'").first()).n,1);
  assert.equal(await count('model_version_files'),4);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM registry_audit WHERE actor_id != 'fixture'").first()).n,0);
  const metric={run_id:'run',key:'accuracy',value:0.5,timestamp:1,step:0};
  assert.equal((await call('runs/log-metric',metric)).status,200);
  assert.equal((await call('runs/log-metric',metric)).status,200);
  assert.equal(await count('run_metrics'),1);
  assert.equal((await call('runs/log-metric',{...metric,value:0.7})).status,200);
  const latest=await gateway.fetch(new Request('http://localhost/api/2.0/mlflow/runs/get?run_id=run',{headers:{authorization:'Bearer '+token}}));
  assert.equal((await latest.json()).run.data.metrics[0].value,0.7);
  const param={run_id:'run',key:'p',value:'a'};
  assert.equal((await call('runs/log-parameter',param)).status,200);
  assert.equal((await call('runs/log-parameter',param)).status,200);
  assert.equal((await call('runs/log-parameter',{...param,value:'b'})).status,400);
  await db.prepare("INSERT INTO artifact_uploads(upload_id,experiment_id,run_id,path,object_key,num_parts,state) VALUES ('lost','ex','run','lost/file','lost-key',1,'available')").run();
  const lostVersion=spawn(process.env.PYTHON || '/private/tmp/tenjin-p01-venv/bin/python',[root+'/tests/t02/lost_create.py'],{stdio:'inherit',env:{PATH:process.env.PATH,TENJIN_URL:url,TENJIN_CASE:'version',MLFLOW_TRACKING_TOKEN:token,MLFLOW_DISABLE_AGENT_HINT:'1'}});
  assert.equal(await new Promise((resolve,reject)=>{lostVersion.on('error',reject);lostVersion.on('exit',resolve)}),0);
  assert.equal((await db.prepare('SELECT count FROM fault_counter').first()).count,2);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM model_versions WHERE source='runs:/run/lost'").first()).n,1);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM registry_events WHERE event_type='model_version.created' AND json_extract(payload,'$.source')='runs:/run/lost'").first()).n,1);
  await db.prepare("UPDATE credentials SET expires_at=unixepoch()-1 WHERE id='fixture'").run();
  assert.equal((await create()).status,403);
  assert.equal((await call('runs/log-metric',metric)).status,403);
  await db.prepare("UPDATE credentials SET expires_at=unixepoch()+300,revoked=1 WHERE id='fixture'").run();
  assert.equal((await create()).status,403);
  assert.equal((await call('runs/log-metric',metric)).status,403);
  assert.deepEqual(await Promise.all(['model_versions','model_version_files','webhook_deliveries'].map(count)),[5,5,8]);
  console.log('PASS local D1 atomic registry, FTS and delivery rollback, concurrency, aliases, retry and revocation');
} finally {await mf.dispose();}
