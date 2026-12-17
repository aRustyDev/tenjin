import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {exportState} from '../../workers/core/export-state.mjs';

if (!process.env.MINIFLARE_MODULE || process.env.TENJIN_R2_LIVE !== '0') throw Error('local Miniflare required');
const {Miniflare}=await import(pathToFileURL(process.env.MINIFLARE_MODULE).href);
const paths=['tests/t06/cleanup-worker.mjs','workers/core/export-state.mjs'];
const modules=Object.fromEntries(await Promise.all(paths.map(async path=>[path,{type:'esm',contents:await readFile(path,'utf8')}])));
const directory=await mkdtemp(join(tmpdir(),'tenjin-local-cleanup-'));
const config={host:'127.0.0.1',resourcePersistencePath:directory,workers:[{config:{
  name:'cleanup',compatibilityDate:'2026-12-06',manifest:{mainModule:paths[0],modules},
  env:{DB:{type:'d1',id:'disposable-exports'}},
}}]};
let mf,db,state;
async function start() {
  mf=new Miniflare(config);
  db=await mf.getD1Database('DB','cleanup');
  state=exportState(db);
}
async function tick(second) {
  const worker=await mf.getWorker('cleanup');
  const result=await worker.scheduled({scheduledTime:second*1000,cron:'* * * * *'});
  assert.equal(result.outcome,'ok');
}
async function abandoned() {
  return (await db.prepare('SELECT COUNT(*) AS n FROM export_abandoned').first()).n;
}
async function seed(principal,requestId,ttl) {
  const job=await state.admit({principal,requestId,bounds:{experimentIds:['one']},fields:['id'],maxPages:2});
  const {fence}=await state.claim(job.id,'original',100,ttl);
  await state.putIntent(job.id,0,'{}','original',fence,101);
  return {id:job.id,fence};
}
try {
  await start();
  await db.prepare('CREATE TABLE runs(run_id TEXT PRIMARY KEY)').run();
  for(const file of ['schema','migrations/0008_export_jobs','migrations/0009_export_page_intents','migrations/0012_export_retention']){
    const sql=(await readFile('workers/core/'+file+'.sql','utf8')).replace(/^\s*--.*$/gm,'');
    await db.batch(sql.match(/\s*(?:CREATE TRIGGER\b[\s\S]*?\bEND|[^;]+);/g).map(s=>db.prepare(s)));
  }
  for(const principal of ['fixture-owner','other']){
    await db.prepare('INSERT INTO credentials VALUES (?,?,0,9999999999)').bind(principal,principal).run();
    for(const action of ['read','export'])
      await db.prepare("INSERT INTO permissions VALUES (?,'one',?)").bind(principal,action).run();
  }
  const first=await seed('fixture-owner','one',10), second=await seed('fixture-owner','two',11);
  const active=await seed('fixture-owner','live',500), foreign=await seed('other','other',10);
  const recovered=await seed('fixture-owner','recovered',10);
  assert.ok(await state.claim(recovered.id,'new',120,500));
  // A lease expiring is insufficient to abandon an export. Only the fixture
  // owner sets retention. Protect unconfigured jobs even after a cold start.
  const unconfigured=await seed('fixture-owner','no-deadline',10);
  for(const [job,deadline] of [[first,110],[second,111],[active,110],[foreign,110],[recovered,125]]) {
    await db.prepare('INSERT INTO export_retention(job_id,abandon_after) VALUES (?,?)').bind(job.id,deadline).run();
  }
  await tick(169);
  assert.equal(await abandoned(),0);
  // Both deadlines have passed. The one-row limit must leave the second job intact.
  await tick(180);
  assert.equal(await abandoned(),1);
  assert.equal(await state.getIntent(first.id,0),null);
  assert.equal(await state.getIntent(second.id,0),'{}');
  await mf.dispose(); mf=null;
  await start();
  await tick(240);
  await tick(240);
  assert.equal(await abandoned(),2);
  for(const job of [first,second]){
    assert.equal(await state.getIntent(job.id,0),null);
    assert.equal(await state.claim(job.id,'late',250,500),null);
    await assert.rejects(state.assertClaim(job.id,'original',job.fence,101),/claim lost/);
  }
  for(const job of [active,foreign,recovered,unconfigured]) assert.equal(await state.getIntent(job.id,0),'{}');
  assert.equal((await state.get(recovered.id)).claimOwner,'new');
  assert.ok(await state.claim(unconfigured.id,'resumed',250,500));
  assert.equal(await state.getIntent(unconfigured.id,0),'{}');
  console.log('PASS explicit retention, grace, restart, duplicate tick, stale fencing and recovery without a deadline');
} finally {
  try {await mf?.dispose();} finally {await rm(directory,{recursive:true,force:true});}
}
