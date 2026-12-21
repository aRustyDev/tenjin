// Offline only. The real private chain shares one disposable local D1.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {prepareFixture, install, verify, scopeExperiment, revoke, verifyRevoked} from '../../scripts/t02-d1/credentials.mjs';
import {exerciseLostCreate} from './caller-fault.mjs';

const root=fileURLToPath(new URL('../..',import.meta.url)).replace(/\/$/,'');
const file=path=>({type:'esm',contents:readFileSync(`${root}/${path}`,'utf8')});
const corePaths=['workers/core/index.mjs','workers/observability.mjs','workers/core/tracking.mjs','workers/core/registry.mjs','workers/core/artifacts.mjs','workers/artifacts/grant.mjs'];
const {Miniflare}=await import(process.env.MINIFLARE_MODULE ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare');
const fixture=prepareFixture();
const localD1={type:'d1',id:'caller-lifecycle-local'};
const mf=new Miniflare({host:'127.0.0.1',workers:[
  {config:{name:'caller',compatibilityDate:'2026-12-06',manifest:{mainModule:'workers/t02-caller/index.mjs',modules:{'workers/t02-caller/index.mjs':file('workers/t02-caller/index.mjs')}},env:{GATEWAY:{type:'worker',worker:'gateway'}}}},
  {config:{name:'gateway',compatibilityDate:'2026-12-06',manifest:{mainModule:'workers/gateway/index.mjs',modules:{'workers/observability.mjs':file('workers/observability.mjs'),'workers/gateway/index.mjs':file('workers/gateway/index.mjs')}},env:{CORE:{type:'worker',worker:'fault'}}}},
  {config:{name:'fault',compatibilityDate:'2026-12-06',manifest:{mainModule:'workers/t02-fault/index.mjs',modules:{'workers/t02-fault/index.mjs':file('workers/t02-fault/index.mjs')}},
    env:{T02_MODEL:{type:'text',value:fixture.model_name},CORE:{type:'worker',worker:'core'},DB:localD1}}},
  {config:{name:'core',compatibilityDate:'2026-12-06',manifest:{mainModule:'workers/core/index.mjs',modules:Object.fromEntries(corePaths.map(p=>[p,file(p)]))},env:{DB:localD1}}},
]});
let db, attempted=false;
try {
  db=await mf.getD1Database('DB','core');
  const manifest=JSON.parse(readFileSync(`${root}/scripts/t02-d1/manifest.json`));
  for(const path of [...manifest.fresh,...manifest.lineage]) {
    const sql=readFileSync(`${root}/${path}`,'utf8').replace(/^--.*$/gm,'');
    for(const statement of sql.match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g)||[]) if(statement.trim()) await db.prepare(statement).run();
  }
  const caller=await mf.getWorker('caller');
  const call=(path,{body,token=fixture.token,method='POST',host='127.0.0.1'}={})=>caller.fetch(new Request(`http://${host}/api/2.0/mlflow/${path}`,{method,headers:{authorization:`Bearer ${token}`,'content-type':'application/json','x-user-id':'forged'},...(body ? {body:JSON.stringify(body)} : {})}));
  attempted=true;
  await install(db,fixture);
  assert.equal(await verify(db,fixture),true);
  assert.equal((await call('experiments/create',{body:{name:fixture.experiment_name},token:'short'})).status,401);
  assert.equal((await call('experiments/create',{body:{name:fixture.experiment_name},host:'example.invalid'})).status,404);
  const created=await call('experiments/create',{body:{name:fixture.experiment_name}});
  assert.equal(created.status,200);
  const experimentId=(await created.json()).experiment_id;
  await scopeExperiment(db,fixture,experimentId);
  assert.equal(await verify(db,fixture,{experimentId}),true);
  assert.equal((await call('experiments/create',{body:{name:fixture.experiment_name+'-denied'}})).status,403);
  const run=await call('runs/create',{body:{experiment_id:experimentId,run_name:'synthetic-caller'}});
  assert.equal(run.status,200);
  const runId=(await run.json()).run.info.run_id;
  assert.equal((await call('runs/log-parameter',{body:{run_id:runId,key:'caller',value:'verified'}})).status,200);
  const read=await call(`runs/get?run_id=${encodeURIComponent(runId)}`,{method:'GET'});
  assert.equal(read.status,200);
  assert.ok((await read.json()).run.data.params.some(p=>p.key==='caller' && p.value==='verified'));
  await exerciseLostCreate({db,call,fixture,experimentId,runId,url:await mf.ready});
  await revoke(db,fixture);
  assert.equal(await verifyRevoked(db,fixture),true);
  assert.equal((await call(`runs/get?run_id=${encodeURIComponent(runId)}`,{method:'GET'})).status,403);
  assert.equal((await call('runs/log-parameter',{body:{run_id:runId,key:'after-revoke',value:'denied'}})).status,403);
  console.log('PASS local Caller → Gateway → Fault → Core, revoked read and write denied');
} finally {
  try {
    if(attempted) {
      await revoke(db,fixture);
      assert.equal(await verifyRevoked(db,fixture),true);
    }
  } finally { await mf.dispose(); }
}
