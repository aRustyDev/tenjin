import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {exportState} from '../../workers/core/export-state.mjs';
import {r2Objects} from '../../workers/export/r2-objects.mjs';
import {streamExport} from '../../workers/export/local-workflow.mjs';
import {privateExportReader} from '../../workers/export/private-access.mjs';
import {createHash} from 'node:crypto';
if (!process.env.MINIFLARE_MODULE || process.env.TENJIN_R2_LIVE !== '0') throw Error('local Miniflare and TENJIN_R2_LIVE=0 required');
const {Miniflare}=await import(pathToFileURL(process.env.MINIFLARE_MODULE).href);
const paths=['tests/t06/workflow-worker.mjs','tests/t06/workflow-claims.mjs','workers/core/export-claims.mjs','workers/core/export-authority.mjs','workers/export/recovery-orchestrator.mjs','workers/export/recovery-diagnostics.mjs','workers/core/export-state.mjs','workers/export/scheduled-recovery.mjs','workers/export/local-workflow.mjs','workers/export/r2-objects.mjs','workers/export/private-access.mjs','tests/t06/access-core-worker.mjs','workers/core/export-access.mjs'];
const modules=Object.fromEntries(await Promise.all(paths.map(async path=>[path,{type:'esm',contents:await readFile(path,'utf8') }])));
const directory=await mkdtemp(join(tmpdir(),'tenjin-export-workflow-'));
let mf;
try {
  const token='fixture-workflow-owner-token-123456';
  mf=new Miniflare({resourcePersistencePath:directory,workers:[
    {config:{name:'t06-workflow',compatibilityDate:'2026-12-06',manifest:{mainModule:paths[0],modules},exports:{ExportFixture:{type:'workflow',name:'t06-export-workflow'}},env:{DB:{type:'d1',id:'t06-wf-db'},EXPORTS:{type:'r2',name:'t06-wf-r2'},CORE:{type:'worker',worker:'core'},FIXTURE_BEARER:{type:'text',value:`Bearer ${token}`},FAIL_ONCE:{type:'text',value:'yes'}}}},
    {config:{name:'core',compatibilityDate:'2026-12-06',manifest:{mainModule:'tests/t06/access-core-worker.mjs',modules},env:{DB:{type:'d1',id:'t06-wf-db'}}}},
  ]});
  const db=await mf.getD1Database('DB','t06-workflow');
  await db.prepare('CREATE TABLE runs(run_id TEXT PRIMARY KEY,experiment_id TEXT NOT NULL,user_id TEXT NOT NULL,start_time INTEGER NOT NULL,run_name TEXT NOT NULL)').run();
  const base=await readFile('workers/core/schema.sql','utf8');
  await db.batch(base.match(/\s*(?:CREATE TRIGGER\b[\s\S]*?\bEND|[^;]+);/g).map(s=>db.prepare(s)));
  const schema=await readFile('workers/core/migrations/0008_export_jobs.sql','utf8');
  await db.batch(schema.match(/\s*(?:CREATE TRIGGER\b[\s\S]*?\bEND|[^;]+);/g).map(s=>db.prepare(s)));
  await db.prepare(await readFile('workers/core/migrations/0009_export_page_intents.sql','utf8')).run();
  await db.batch((await readFile('workers/core/migrations/0012_export_retention.sql','utf8')).replace(/^--.*$/gm,'').split(';').filter(s=>s.trim()).map(s=>db.prepare(s)));
  await db.prepare('CREATE TABLE fixture_terminal_fault (job_id TEXT PRIMARY KEY)').run();
  await db.prepare('CREATE TABLE fixture_faults (job_id TEXT PRIMARY KEY)').run();
  await db.prepare('CREATE TABLE fixture_revocations (job_id TEXT PRIMARY KEY)').run();
  await db.prepare('CREATE TABLE fixture_cas_revocations (job_id TEXT PRIMARY KEY)').run();
  await db.prepare('CREATE TABLE fixture_final_faults (job_id TEXT NOT NULL,phase TEXT NOT NULL,PRIMARY KEY(job_id,phase))').run();
  await db.prepare('CREATE TABLE fixture_ready (job_id TEXT NOT NULL)').run();
  await db.prepare("CREATE TRIGGER fixture_ready_count AFTER UPDATE OF status ON export_jobs WHEN OLD.status<>'ready' AND NEW.status='ready' BEGIN INSERT INTO fixture_ready VALUES (NEW.id); END;").run();
  const digest=createHash('sha256').update(token).digest('hex');
  await db.prepare('INSERT INTO credentials VALUES (?,?,0,?)').bind('owner',digest,Math.floor(Date.now()/1000)+300).run();
  await db.prepare("INSERT INTO permissions VALUES ('owner','one','read'),('owner','one','export')").run();
  await db.prepare("WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<101) INSERT INTO runs SELECT 'allowed-'||n,'one','private',n,'A' FROM ids").run();
  await db.prepare("INSERT INTO runs VALUES ('neighbor','other','secret',102,'B')").run();
  const ledger=exportState(db);
  const core=await mf.getWorker('core');
  const admission=await core.fetch(new Request('https://core.internal/internal/export/admit',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({requestId:'one',bounds:{experimentIds:['one']},fields:['id'],maxPages:3})}));
  assert.equal(admission.status,200);
  const job=await admission.json();
  const worker=await mf.getWorker('t06-workflow');
  const url=`http://local.test/?id=${job.id}`;
  const old=await ledger.claim(job.id,'expired-owner',Math.floor(Date.now()/1000)-400,1);
  assert.ok(old);
  for(let i=0;i<2;i++) assert.equal((await worker.scheduled({scheduledTime:Date.now(),cron:'* * * * *'})).outcome,'ok');
  let status;
  for(let i=0;i<100;i++) {
    const response=await worker.fetch(new Request(url));
    status=await response.json();
    if (status.status==='complete'||status.status==='errored'||status.status==='terminated') break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(status.status,'complete',JSON.stringify(status));
  assert.equal((await ledger.get(job.id)).status,'ready');
  assert.equal((await ledger.get(job.id)).fence,old.fence+1);
  await assert.rejects(ledger.assertClaim(job.id,'expired-owner',old.fence,Math.floor(Date.now()/1000)-400),/claim lost/);
  assert.deepEqual(status.output,{jobId:job.id,status:'ready'});
  assert.ok(await db.prepare('SELECT job_id FROM fixture_faults WHERE job_id=?').bind(job.id).first());
  assert.equal((await db.prepare('SELECT count(*) AS n FROM fixture_final_faults WHERE job_id=?').bind(job.id).first()).n,2);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM fixture_ready WHERE job_id=?').bind(job.id).first()).n,1);
  const objects=r2Objects(await mf.getR2Bucket('EXPORTS','t06-workflow'));
  const reader=privateExportReader(core,`Bearer ${token}`);
  assert.deepEqual(await new Response(await streamExport(job.id,`Bearer ${token}`,{state:ledger,reader,objects})).json(),Array.from({length:101},(_,i)=>({id:`allowed-${i+1}`})));
  assert.equal((await ledger.getChunk(job.id,0)).count,100);
  assert.equal((await ledger.getChunk(job.id,1)).count,1);
  await assert.rejects(streamExport(job.id,'Bearer fixture-neighbor-token-1234',{state:ledger,reader,objects}),/denied/);
  await db.prepare("DELETE FROM permissions WHERE credential_id='owner' AND action='read'").run();
  await assert.rejects(streamExport(job.id,`Bearer ${token}`,{state:ledger,reader,objects}),/denied/);
  await db.prepare("INSERT INTO permissions VALUES ('owner','one','read')").run();
  const retryAdmission=await core.fetch(new Request('https://core.internal/internal/export/admit',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({requestId:'terminal-retry',bounds:{experimentIds:['one']},fields:['id'],maxPages:3})}));
  const retryJob=await retryAdmission.json();
  await db.prepare('INSERT INTO fixture_terminal_fault VALUES (?)').bind(retryJob.id).run();
  const retryUrl=`http://local.test/?id=${retryJob.id}`;
  assert.equal((await worker.scheduled({scheduledTime:Date.now(),cron:'* * * * *'})).outcome,'ok');
  let retryStatus;
  for(let i=0;i<150;i++) {
    retryStatus=await (await worker.fetch(new Request(retryUrl))).json();
    if (retryStatus.status==='errored') break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(retryStatus.status,'errored',JSON.stringify(retryStatus));
  assert.equal((await worker.scheduled({scheduledTime:Date.now(),cron:'* * * * *'})).outcome,'ok');
  for(let i=0;i<150;i++) {
    retryStatus=await (await worker.fetch(new Request(retryUrl))).json();
    if (retryStatus.status==='complete') break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(retryStatus.status,'complete',JSON.stringify(retryStatus));
  assert.equal((await ledger.get(retryJob.id)).status,'ready');
  const deniedAdmission=await core.fetch(new Request('https://core.internal/internal/export/admit',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({requestId:'revoked',bounds:{experimentIds:['one']},fields:['id'],maxPages:3})}));
  const deniedJob=await deniedAdmission.json();
  await db.prepare('INSERT INTO fixture_revocations VALUES (?)').bind(deniedJob.id).run();
  const deniedUrl=`http://local.test/?id=${deniedJob.id}`;
  assert.equal((await worker.fetch(new Request(deniedUrl,{method:'POST'}))).status,200);
  let deniedStatus;
  for(let i=0;i<150;i++) {
    deniedStatus=await (await worker.fetch(new Request(deniedUrl))).json();
    if (deniedStatus.status==='errored'||deniedStatus.status==='complete') break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(deniedStatus.status,'errored',JSON.stringify(deniedStatus));
  assert.notEqual((await ledger.get(deniedJob.id)).status,'ready');
  assert.equal((await db.prepare('SELECT count(*) AS n FROM export_chunks WHERE job_id=?').bind(deniedJob.id).first()).n,1);
  await db.prepare("INSERT INTO permissions VALUES ('owner','one','read')").run();
  const casAdmission=await core.fetch(new Request('https://core.internal/internal/export/admit',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({requestId:'cas-revoked',bounds:{experimentIds:['one']},fields:['id'],maxPages:3})}));
  const casJob=await casAdmission.json();
  await db.prepare('INSERT INTO fixture_cas_revocations VALUES (?)').bind(casJob.id).run();
  const casUrl=`http://local.test/?id=${casJob.id}`;
  assert.equal((await worker.fetch(new Request(casUrl,{method:'POST'}))).status,200);
  let casStatus;
  for(let i=0;i<150;i++) {
    casStatus=await (await worker.fetch(new Request(casUrl))).json();
    if (casStatus.status==='errored'||casStatus.status==='complete') break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(casStatus.status,'errored',JSON.stringify(casStatus));
  assert.notEqual((await ledger.get(casJob.id)).status,'ready');
  assert.equal((await db.prepare('SELECT count(*) AS n FROM fixture_ready WHERE job_id=?').bind(casJob.id).first()).n,0);
  console.log('PASS local scheduled event starts Workflow, duplicate tick, lost-ack retry and in-flight revocation');
} finally {await mf?.dispose(); await rm(directory,{recursive:true,force:true});}
