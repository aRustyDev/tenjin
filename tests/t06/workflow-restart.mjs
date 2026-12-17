import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {exportState} from '../../workers/core/export-state.mjs';
if (!process.env.MINIFLARE_MODULE || process.env.TENJIN_R2_LIVE!=='0') throw Error('local Miniflare and TENJIN_R2_LIVE=0 required');
const {Miniflare}=await import(pathToFileURL(process.env.MINIFLARE_MODULE).href);
const files=['tests/t06/workflow-worker.mjs','workers/core/export-state.mjs','workers/export/local-workflow.mjs','workers/export/r2-objects.mjs','workers/export/private-access.mjs','tests/t06/access-core-worker.mjs','workers/core/export-access.mjs'];
const modules=Object.fromEntries(await Promise.all(files.map(async file=>[file,{type:'esm',contents:await readFile(file,'utf8') }])));
const directory=await mkdtemp(join(tmpdir(),'tenjin-workflow-restart-'));
const token='fixture-workflow-owner-token-123456';
const config={resourcePersistencePath:directory,workers:[
  {config:{name:'t06-workflow',compatibilityDate:'2026-12-06',manifest:{mainModule:files[0],modules},exports:{ExportFixture:{type:'workflow',name:'t06-export-workflow'}},env:{DB:{type:'d1',id:'t06-wf-db'},EXPORTS:{type:'r2',name:'t06-wf-r2'},CORE:{type:'worker',worker:'core'},FIXTURE_BEARER:{type:'text',value:`Bearer ${token}`}}}},
  {config:{name:'core',compatibilityDate:'2026-12-06',manifest:{mainModule:files[5],modules},env:{DB:{type:'d1',id:'t06-wf-db'}}}},
]};
let mf;
try {
  mf=new Miniflare(config);
  let db=await mf.getD1Database('DB','t06-workflow');
  await db.prepare('CREATE TABLE runs(run_id TEXT PRIMARY KEY,experiment_id TEXT NOT NULL,user_id TEXT NOT NULL,start_time INTEGER NOT NULL,run_name TEXT NOT NULL)').run();
  for (const file of ['workers/core/schema.sql','workers/core/migrations/0008_export_jobs.sql','workers/core/migrations/0009_export_page_intents.sql']) {
    const sql=await readFile(file,'utf8');
    await db.batch(sql.match(/\s*(?:CREATE TRIGGER\b[\s\S]*?\bEND|[^;]+);/g).map(s=>db.prepare(s)));
  }
  await db.prepare('CREATE TABLE fixture_faults(job_id TEXT PRIMARY KEY)').run();
  await db.prepare('CREATE TABLE fixture_revocations(job_id TEXT PRIMARY KEY)').run();
  await db.prepare('CREATE TABLE fixture_cas_revocations(job_id TEXT PRIMARY KEY)').run();
  await db.prepare('CREATE TABLE fixture_final_faults(job_id TEXT NOT NULL,phase TEXT NOT NULL,PRIMARY KEY(job_id,phase))').run();
  await db.prepare('INSERT INTO credentials VALUES (?,?,0,?)').bind('owner',createHash('sha256').update(token).digest('hex'),Math.floor(Date.now()/1000)+300).run();
  await db.prepare("INSERT INTO permissions VALUES ('owner','one','read'),('owner','one','export')").run();
  await db.prepare("WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<101) INSERT INTO runs SELECT 'allowed-'||n,'one','private',n,'A' FROM ids").run();
  const core=await mf.getWorker('core');
  const admission=await core.fetch(new Request('https://core.internal/internal/export/admit',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({requestId:'restart',bounds:{experimentIds:['one']},fields:['id'],maxPages:3})}));
  const job=await admission.json();
  let worker=await mf.getWorker('t06-workflow');
  const url=`http://local.test/?id=${job.id}`;
  assert.equal((await worker.fetch(new Request(url,{method:'POST'}))).status,200);
  let fault=false;
  for(let i=0;i<400;i++) {
    fault=!!await db.prepare('SELECT job_id FROM fixture_faults WHERE job_id=?').bind(job.id).first();
    if(fault) break;
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  assert.equal(fault,true,'injection not reached');
  assert.ok(await exportState(db).getChunk(job.id,0));
  await mf.dispose(); mf=null;
  mf=new Miniflare(config);
  db=await mf.getD1Database('DB','t06-workflow');
  worker=await mf.getWorker('t06-workflow');
  let status;
  for(let i=0;i<150;i++) {
    status=await (await worker.fetch(new Request(url))).json();
    if(status.status==='complete'||status.status==='errored') break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  if (status.status!=='complete') {
    console.log(`BLOCKED local Workflow did not complete within 15 seconds after runtime restart (status ${status.status})`);
    process.exitCode=2;
  } else {
    assert.equal((await exportState(db).get(job.id)).status,'ready');
    console.log('PASS local Workflow runtime restart after page checkpoint and lost acknowledgement');
  }
} finally {await mf?.dispose();await rm(directory,{recursive:true,force:true});}
