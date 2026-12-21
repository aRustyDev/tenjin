import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createHash,randomBytes} from 'node:crypto';

if (process.env.TENJIN_R2_LIVE!=='0' || !process.env.MINIFLARE_MODULE || !process.env.PYTHON)
  throw Error('Local fixtures require disabled R2, pinned Miniflare and Python');
const {Miniflare}=await import(pathToFileURL(process.env.MINIFLARE_MODULE).href);
const worker=(name,paths,env)=>({config:{name,compatibilityDate:'2026-12-06',
  manifest:{mainModule:paths[0],modules:Object.fromEntries(paths.map(path=>[path,
    {type:'esm',contents:readFileSync('workers/'+path,'utf8')}]))},env}});
const mf=new Miniflare({host:'127.0.0.1',workers:[
  worker('gateway',['gateway/index.mjs','observability.mjs'],{CORE:{type:'worker',worker:'core'}}),
  worker('core',['core/index.mjs','core/registry.mjs','core/tracking.mjs','core/artifacts.mjs',
    'artifacts/grant.mjs','observability.mjs'],{DB:{type:'d1',id:'registry-routes'},
      SEARCH_CURSOR_KEY:{type:'text',value:randomBytes(32).toString('hex')}}),
]});
try {
  const db=await mf.getD1Database('DB','core');
  const exec=sql=>db.prepare(sql).run();
  const count=sql=>db.prepare('SELECT count(*) n FROM '+sql).first('n');
  for (const file of ['schema','tracking','artifacts','registry','migrations/0004_local_transactions',
      'migrations/0005_lineage','migrations/0006_storage_profiles','migrations/0007_hook_receipts',
      'migrations/0017_registry_routes']) {
    const sql=readFileSync('workers/core/'+file+'.sql','utf8').replace(/^\s*--.*$/gm,'');
    for (const part of sql.match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g) ?? []) {
      if (part.trim()) await exec(part);
    }
  }
  const token=crypto.randomUUID(),neighbor=crypto.randomUUID();
  for (const [actor,session] of [['owner',token],['other',neighbor]]) {
    await db.prepare('INSERT INTO credentials VALUES (?,?,0,unixepoch()+300)')
      .bind(actor,createHash('sha256').update(session).digest('hex')).run();
  }
  await exec("INSERT INTO experiments(experiment_id,name) VALUES ('one','fixture')");
  await exec("INSERT INTO runs(run_id,experiment_id,user_id,start_time,run_name) VALUES ('run','one','actor',1,'fixture')");
  await exec("INSERT INTO permissions VALUES ('owner','one','read')");
  await exec("INSERT INTO artifact_uploads(upload_id,experiment_id,run_id,path,object_key,num_parts,state) VALUES ('u','one','run','lost/file','fixture',1,'available')");
  for (const name of ['registry-fixture','registry-renamed','scoped']) {
    for (const action of ['read','write']) await db.prepare("INSERT INTO model_permissions VALUES('owner',?,?)").bind(name,action).run();
  }
  const url=await mf.ready;
  assert.equal(url.hostname,'127.0.0.1');
  const sdk=spawn(process.env.PYTHON,['-B','tests/t02/registry-routes.py'],{stdio:'inherit',timeout:60000,
    env:{PATH:process.env.PATH,TMPDIR:process.env.TMPDIR,TENJIN_URL:url.origin,MLFLOW_TRACKING_TOKEN:token,
      MLFLOW_ENABLE_TELEMETRY:'false',MLFLOW_DISABLE_AGENT_HINT:'1',NO_PROXY:'127.0.0.1,localhost',
      MLFLOW_HTTP_REQUEST_MAX_RETRIES:'0',MLFLOW_HTTP_REQUEST_TIMEOUT:'4'}});
  assert.equal((await once(sdk,'close'))[0],0);
  for (const table of ['registered_models','model_versions','model_version_files','model_aliases','registry_search',
    'registry_command','webhook_deliveries']) assert.equal(await count(table),0,table);
  const events=(await db.prepare('SELECT event_type FROM registry_events ORDER BY rowid').all()).results.map(x=>x.event_type);
  assert.deepEqual(events,['registered_model.created','model_version.created','model_version_tag.set',
    'model_version_alias.created','model_version_tag.deleted','model_version_alias.deleted','model_version.created','model_version.created']);
  assert.equal(await count('hook_event_snapshots'),events.length);
  const payloads=(await db.prepare("SELECT payload FROM hook_event_snapshots WHERE event_type IN ('model_version_tag.set','model_version_tag.deleted','model_version_alias.deleted') ORDER BY rowid").all()).results;
  assert.deepEqual(payloads.map(x=>JSON.parse(x.payload)),[
    {name:'registry-fixture',version:'1',key:'env.name',value:'stage'},
    {name:'registry-renamed',version:'1',key:'env.name'},
    {name:'registry-renamed',alias:'stable'},
  ]);
  assert.equal(await count("registry_audit WHERE actor_id<>'owner'"),0);

  const gateway=await mf.getWorker('gateway');
  async function call(method,path,body,status=200,bearer=token) {
    const response=await gateway.fetch('http://127.0.0.1/api/2.0/mlflow/'+path,{method,
      headers:{authorization:'Bearer '+bearer,'content-type':'application/json'},body:JSON.stringify(body)});
    const result=await response.json();
    assert.equal(response.status,status,method+' '+path.split('?')[0]+' '+(result.error_code ?? ''));
    return result;
  }
  const name='scoped';
  await call('POST','registered-models/create',{name});
  const create=()=>call('POST','model-versions/create',{name,run_id:'run',source:'runs:/run/lost'});
  const versions=await Promise.all([create(),create()]);
  assert.deepEqual(versions.map(v=>v.model_version.version).sort(),['1','2']);
  await call('POST','registered-models/alias',{name,version:'1',alias:'stable'});
  const page=await call('GET','model-versions/search?max_results=1');
  const next='model-versions/search?max_results=1&page_token='+encodeURIComponent(page.next_page_token);
  assert.equal(page.model_versions.length,1);
  await call('GET',next,undefined,400,neighbor);
  await call('GET',next+'&filter=name%3D%27scoped%27',undefined,400);
  await call('POST','registered-models/rename',{name,new_name:'forbidden'},403);
  await call('PATCH','registered-models/update',{name,description:'denied'},403,neighbor);
  await exec("INSERT INTO model_permissions VALUES('other','scoped','write')");
  await exec("INSERT INTO permissions VALUES('other','one','read')");
  await call('PATCH','registered-models/update',{name,description:'denied'},403,neighbor);
  await call('PATCH','model-versions/update',{name,version:'1',description:'denied'},403,neighbor);
  assert.equal(await count("registry_audit WHERE actor_id='other'"),0);
  assert.equal(await count('registered_models WHERE description IS NOT NULL'),0);
  assert.equal(await count('model_versions WHERE description IS NOT NULL'),0);
  await call('POST','model-versions/set-tag',{name,version:'1',key:'bad"',value:'invalid'},400);
  await call('GET','model-versions/search?filter=unsupported',undefined,400);
  await exec("DELETE FROM permissions WHERE credential_id='owner'");
  assert.deepEqual((await call('GET',next)).model_versions,[]);
  await call('DELETE','registered-models/alias',{name,alias:'stable'},404);
  await call('DELETE','model-versions/delete',{name,version:'1'},404);
  await call('PATCH','model-versions/update',{name,version:'1',description:'denied'},404);
  await call('DELETE','registered-models/delete',{name},404);
  await exec("INSERT INTO permissions VALUES('owner','one','read')");
  const auditBefore=await count('registry_audit');
  const eventBefore=await count('registry_events');
  await exec("CREATE TRIGGER fail_event BEFORE INSERT ON registry_events BEGIN SELECT RAISE(ABORT,'test projection failure'); END");
  await call('DELETE','registered-models/alias',{name,alias:'stable'},503);
  await call('POST','model-versions/set-tag',{name,version:'1',key:'key',value:'value'},503);
  assert.equal(await count('registry_audit'),auditBefore);
  assert.equal(await count('registry_events'),eventBefore);
  assert.equal(await count("registry_search WHERE registry_search MATCH 'stable'"),1);
  assert.deepEqual((await call('GET','registered-models/alias?name=scoped&alias=stable')).model_version.tags,[]);
  await exec('DROP TRIGGER fail_event');
  await call('POST','registered-models/rename',{name,new_name:'registry-renamed'},400);
  await call('DELETE','model-versions/delete',{name,version:'1'});
  assert.equal(await count('model_aliases'),0);
  assert.equal(await count('model_version_files'),1);
  await call('GET','model-versions/get-download-uri?name=scoped&version=1',undefined,404);
  await exec("UPDATE credentials SET revoked=1 WHERE id='owner'");
  await call('GET','model-versions/search',undefined,403);
  await call('DELETE','registered-models/delete',{name},403);
  assert.equal(await count('registry_command'),0);
  assert.equal(await count('webhook_deliveries'),0);
  console.log('PASS source and model denials, cursor isolation, concurrent versions, atomic rollback, pin release and revocation');
} finally {await mf.dispose();}
