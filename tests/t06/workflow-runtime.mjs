import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {exportState} from '../../workers/core/export-state.mjs';
if (!process.env.MINIFLARE_MODULE || process.env.TENJIN_R2_LIVE !== '0') throw Error('local Miniflare and TENJIN_R2_LIVE=0 required');
const {Miniflare}=await import(pathToFileURL(process.env.MINIFLARE_MODULE).href);
const paths=['tests/t06/workflow-worker.mjs','workers/core/export-state.mjs','workers/export/local-workflow.mjs','workers/export/r2-objects.mjs'];
const modules=Object.fromEntries(await Promise.all(paths.map(async path=>[path,{type:'esm',contents:await readFile(path,'utf8') }])));
const directory=await mkdtemp(join(tmpdir(),'tenjin-export-workflow-'));
let mf;
try {
  mf=new Miniflare({resourcePersistencePath:directory,workers:[{config:{name:'t06-workflow',compatibilityDate:'2026-12-06',manifest:{mainModule:paths[0],modules},exports:{ExportFixture:{type:'workflow',name:'t06-export-workflow'}},env:{DB:{type:'d1',id:'t06-wf-db'},EXPORTS:{type:'r2',name:'t06-wf-r2'}}}}]});
  const db=await mf.getD1Database('DB','t06-workflow');
  await db.prepare('CREATE TABLE runs(run_id TEXT PRIMARY KEY)').run();
  const schema=await readFile('workers/core/migrations/0008_export_jobs.sql','utf8');
  await db.batch(schema.match(/\s*(?:CREATE TRIGGER\b[\s\S]*?\bEND|[^;]+);/g).map(s=>db.prepare(s)));
  await db.prepare('CREATE TABLE fixture_faults (job_id TEXT PRIMARY KEY)').run();
  const ledger=exportState(db);
  const job=await ledger.admit({principal:'owner',requestId:'one',bounds:{upper:2},fields:['id'],maxPages:3});
  const worker=await mf.getWorker('t06-workflow');
  const url=`http://local.test/?id=${job.id}`;
  for(let i=0;i<2;i++) assert.equal((await worker.fetch(new Request(url,{method:'POST'}))).status,200);
  let status;
  for(let i=0;i<100;i++) {
    const response=await worker.fetch(new Request(url));
    status=await response.json();
    if (status.status==='complete'||status.status==='errored'||status.status==='terminated') break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(status.status,'complete',JSON.stringify(status));
  assert.equal((await ledger.get(job.id)).status,'ready');
  assert.deepEqual(status.output,{jobId:job.id,status:'ready'});
  assert.ok(await db.prepare('SELECT job_id FROM fixture_faults WHERE job_id=?').bind(job.id).first());
  console.log('PASS local Workflow duplicate start and retry after committed chunk acknowledgement loss');
} finally {await mf?.dispose(); await rm(directory,{recursive:true,force:true});}
