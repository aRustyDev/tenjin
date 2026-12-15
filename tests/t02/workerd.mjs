import { readFileSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const moduleName = process.env.MINIFLARE_MODULE ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare';
const { Miniflare } = await import(moduleName);
const root = fileURLToPath(new URL('../..', import.meta.url));
const file = path => ({type:'esm',contents:readFileSync(root+'/'+path,'utf8')});
const mf = new Miniflare({workers:[
  {config:{name:'gateway',compatibilityDate:'2026-12-06',manifest:{mainModule:'workers/gateway/index.mjs',modules:{'workers/gateway/index.mjs':file('workers/gateway/index.mjs')}},env:{CORE:{type:'worker',worker:'core'}}}},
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
  const token='synthetic-local-token-12345';
  const digest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))).toString('hex');
  await db.prepare("INSERT INTO credentials VALUES ('fixture',?,0,unixepoch()+300)").bind(digest).run();
  await db.prepare("INSERT INTO experiments VALUES ('ex','example')").run();
  await db.prepare("INSERT INTO runs VALUES ('run','ex','user',1,'run')").run();
  for(const action of ['read','write']) {
    await db.prepare('INSERT INTO permissions VALUES (?,?,?)').bind('fixture','ex',action).run();
    await db.prepare('INSERT INTO model_permissions VALUES (?,?,?)').bind('fixture','model',action).run();
  }
  await db.prepare("INSERT INTO artifact_uploads(upload_id,experiment_id,run_id,path,object_key,num_parts,state) VALUES ('u','ex','run','model/file','key',1,'available')").run();
  const gateway=await mf.getWorker('gateway');
  async function call(route,body,credential=token) {
    return gateway.fetch(new Request('http://localhost/api/2.0/mlflow/'+route,{method:'POST',headers:{authorization:'Bearer '+credential,'content-type':'application/json'},body:JSON.stringify(body)}));
  }
  const count=async(table)=>Number((await db.prepare(`SELECT count(*) AS n FROM ${table}`).first()).n);
  assert.equal((await call('registered-models/create',{name:'model'})).status,200);
  assert.equal(await count('registry_events'),1);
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
  const before=await Promise.all(['model_versions','model_version_files','registry_events','webhook_deliveries'].map(count));
  assert.equal((await create()).status,503);
  assert.deepEqual(await Promise.all(['model_versions','model_version_files','registry_events','webhook_deliveries'].map(count)),before);
  await db.prepare('DROP TRIGGER fixture_fail').run();
  for(const version of [1,2]) assert.equal((await call('registered-models/alias',{name:'model',alias:'champion',version:String(version)})).status,200);
  assert.equal((await db.prepare("SELECT version FROM model_aliases WHERE alias='champion'").first()).version,2);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM registry_search WHERE registry_search MATCH 'champion'").first()).n,1);
  assert.equal(await count('model_version_files'),4);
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
  await db.prepare("UPDATE credentials SET expires_at=unixepoch()-1 WHERE id='fixture'").run();
  assert.equal((await create()).status,403);
  assert.equal((await call('runs/log-metric',metric)).status,403);
  await db.prepare("UPDATE credentials SET expires_at=unixepoch()+300,revoked=1 WHERE id='fixture'").run();
  assert.equal((await create()).status,403);
  assert.equal((await call('runs/log-metric',metric)).status,403);
  assert.deepEqual(await Promise.all(['model_versions','model_version_files','webhook_deliveries'].map(count)),[4,4,7]);
  console.log('PASS local D1 atomic registry, FTS and delivery rollback, concurrency, aliases, retry and revocation');
} finally {await mf.dispose();}
