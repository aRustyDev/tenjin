import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {exportState} from '../../workers/core/export-state.mjs';
import {runExport,streamExport} from '../../workers/export/local-workflow.mjs';
import {r2Objects} from '../../workers/export/r2-objects.mjs';
import {privateExportReader} from '../../workers/export/private-access.mjs';
if (!process.env.MINIFLARE_MODULE || process.env.TENJIN_R2_LIVE!=='0') throw Error('local Miniflare and TENJIN_R2_LIVE=0 required');
const {Miniflare}=await import(pathToFileURL(process.env.MINIFLARE_MODULE).href);
const takeover=process.argv[2]==='--takeover';
const paused=process.argv[2]==='--scheduled-paused';
const repeat=process.argv[2]==='--scheduled-repeat';
const scheduled=repeat || paused || process.argv[2]==='--scheduled-recovery';
const retryBoundary=scheduled || ['--retry-boundary','--resume-control'].includes(process.argv[2]);
const resumeControl=process.argv[2]==='--resume-control';
assert.equal(process.argv.length,(takeover || retryBoundary) ? 3 : 2);
const files=['tests/t06/workflow-worker.mjs','workers/core/export-state.mjs','workers/export/scheduled-recovery.mjs','workers/export/local-workflow.mjs','workers/export/r2-objects.mjs','workers/export/private-access.mjs','tests/t06/access-core-worker.mjs','workers/core/export-access.mjs'];
const modules=Object.fromEntries(await Promise.all(files.map(async file=>[file,{type:'esm',contents:await readFile(file,'utf8') }])));
const directory=await mkdtemp(join(tmpdir(),'tenjin-workflow-restart-'));
const token='fixture-workflow-owner-token-123456';
const config={host:'127.0.0.1',resourcePersistencePath:directory,workers:[
  {config:{name:'t06-workflow',compatibilityDate:'2026-12-06',manifest:{mainModule:'tests/t06/workflow-worker.mjs',modules},exports:{ExportFixture:{type:'workflow',name:'t06-export-workflow'}},env:{DB:{type:'d1',id:'t06-wf-db'},EXPORTS:{type:'r2',name:'t06-wf-r2'},CORE:{type:'worker',worker:'core'},FIXTURE_BEARER:{type:'text',value:`Bearer ${token}`},FAIL_REPLACEMENT:{type:'text',value:repeat?'yes':'no'},RECOVER_EXPIRED:{type:'text',value:scheduled?'yes':'no'},RETRY_DELAY:{type:'text',value:retryBoundary?'10 seconds':'1 second'}}}},
  {config:{name:'core',compatibilityDate:'2026-12-06',manifest:{mainModule:'tests/t06/access-core-worker.mjs',modules},env:{DB:{type:'d1',id:'t06-wf-db'}}}},
]};
let mf;
try {
  mf=new Miniflare(config);
  let db=await mf.getD1Database('DB','t06-workflow');
  await db.prepare('CREATE TABLE runs(run_id TEXT PRIMARY KEY,experiment_id TEXT NOT NULL,user_id TEXT NOT NULL,start_time INTEGER NOT NULL,run_name TEXT NOT NULL)').run();
  for (const file of ['workers/core/schema.sql','workers/core/migrations/0008_export_jobs.sql','workers/core/migrations/0009_export_page_intents.sql','workers/core/migrations/0012_export_retention.sql']) {
    const sql=(await readFile(file,'utf8')).replace(/^\s*--.*$/gm,'');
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
  assert.equal(admission.status,200,'local Core admission failed');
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
  if (retryBoundary) {
    // A fault marker precedes the exception; require the persisted failure and retry.
    let observed=false;
    for (let i=0;i<100;i++) {
      const probe=spawnSync('python3',['tests/t06/workflow-retry-probe.py',directory],{encoding:'utf8'});
      if (probe.status===0) { observed=true; break; }
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.equal(observed,true,'persisted retry boundary not observed');
    console.log('PASS persisted attempt failure and retry queue before restart');
  }
  const first=await exportState(db).getChunk(job.id,0);
  assert.equal(first.count,100);
  const original=await exportState(db).get(job.id);
  assert.equal(original.status,'running');
  await mf.dispose(); mf=null;
  mf=new Miniflare(config);
  db=await mf.getD1Database('DB','t06-workflow');
  worker=await mf.getWorker('t06-workflow');
  const state=exportState(db);
  if (resumeControl) await worker.fetch(new Request(url,{method:'PATCH'}));
  assert.deepEqual(await state.getChunk(job.id,0),first);
  if (scheduled) {
    // This is a scheduled repair, distinct from native automatic resume.
    // Wait for wall-clock expiry. Never edit the lease or resume the holder.
    const tick=async()=>assert.equal((await worker.scheduled({
      cron:'* * * * *',scheduledTime:Date.now(),
    })).outcome,'ok');
    const clock=()=>Math.floor(Date.now()/1000);
    assert.ok(original.claimExpires>clock());
    const intent=await state.getIntent(job.id,1);
    assert.equal(typeof intent,'string');
    assert.equal(await state.getChunk(job.id,1),null);
    await tick();
    assert.deepEqual(await state.get(job.id),original);
    const reader=privateExportReader(await mf.getWorker('core'),`Bearer ${token}`);
    const objects=r2Objects(await mf.getR2Bucket('EXPORTS','t06-workflow'));
    await assert.rejects(streamExport(job.id,`Bearer ${token}`,{state,reader,objects}),/export unavailable/);
    if (paused) {
      const response=await worker.fetch(new Request(url,{method:'PATCH'}));
      assert.equal((await response.json()).status,'paused');
    }
    await new Promise(resolve=>setTimeout(resolve,original.claimExpires*1000-Date.now()+100));
    await Promise.all([tick(),tick()]);
    if (paused) {
      assert.equal((await (await worker.fetch(new Request(url))).json()).status,'paused');
      assert.deepEqual(await state.get(job.id),original);
      assert.equal(await state.getIntent(job.id,1),intent);
      assert.equal(await state.getChunk(job.id,1),null);
      await assert.rejects(streamExport(job.id,`Bearer ${token}`,{state,reader,objects}),/export unavailable/);
      console.log('PASS already paused Workflow held across expiry and duplicate scheduled ticks');
    } else {
      let previous=original;
      if (repeat) {
        // Crash the first repair after its claim, before consuming the intent.
        const failedId=job.id+'-recovery-'+original.fence;
        const failedStatus=async()=>(await (await worker.fetch(new Request('http://local.test/?id='+failedId))).json()).status;
        for(let i=0;i<50 && await failedStatus()!=='errored';i++) await new Promise(resolve=>setTimeout(resolve,50));
        assert.equal(await failedStatus(),'errored');
        previous=await state.get(job.id);
        assert.equal(previous.fence,original.fence+1);
        assert.equal(previous.claimOwner,failedId);
        assert.ok(previous.claimExpires>clock());
        await tick();
        assert.deepEqual(await state.get(job.id),previous);
        assert.deepEqual(await state.getChunk(job.id,0),first);
        assert.equal(await state.getIntent(job.id,1),intent);
        assert.equal(await state.getChunk(job.id,1),null);
        await assert.rejects(streamExport(job.id,`Bearer ${token}`,{state,reader,objects}),/export unavailable/);
        await new Promise(resolve=>setTimeout(resolve,previous.claimExpires*1000-Date.now()+100));
        await Promise.all([tick(),tick()]);
      }
      const replacement=job.id+'-recovery-'+previous.fence;
      const recoveryUrl='http://local.test/?id='+replacement;
      let status;
      for (let i=0;i<150;i++) {
        status=(await (await worker.fetch(new Request(recoveryUrl))).json()).status;
        if (status==='complete' || status==='errored') break;
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      assert.equal(status,'complete');
      const ready=await state.get(job.id);
      assert.equal(ready.status,'ready');
      assert.equal(ready.fence,previous.fence+1);
      if (repeat) await assert.rejects(state.assertClaim(job.id,previous.claimOwner,previous.fence,clock()),/claim lost/);
      assert.equal(ready.manifest.key,`${job.id}/attempts/${ready.fence}/manifest`);
      await assert.rejects(state.assertClaim(job.id,original.claimOwner,original.fence,clock()),/claim lost/);
      assert.deepEqual(await state.getChunk(job.id,0),first);
      const second=await state.getChunk(job.id,1);
      assert.equal(second.count,1);
      assert.equal(second.fence,original.fence);
      assert.equal(second.digest,createHash('sha256').update(intent).digest('hex'));
      assert.equal(await state.getIntent(job.id,1),null);
      await tick();
      assert.deepEqual(await state.get(job.id),ready);
      assert.deepEqual(await new Response(await streamExport(job.id,`Bearer ${token}`,{state,reader,objects})).json(),
        Array.from({length:101},(_,i)=>({id:`allowed-${i+1}`})));
      if (repeat) console.log('PASS failed replacement fenced and original checkpoint retained');
      console.log('PASS local scheduled recovery after lease expiry, duplicate ticks, original intent and 101 rows');
    }
  } else if (takeover) {
    // A separate recovery control. Never substitute it for automatic resume.
    const objects=r2Objects(await mf.getR2Bucket('EXPORTS','t06-workflow'));
    const bearer=`Bearer ${token}`;
    const reader=privateExportReader(await mf.getWorker('core'),bearer);
    const clock=()=>Math.floor(Date.now()/1000);
    const stale={owner:original.claimOwner,fence:original.fence};
    // The lost acknowledgement leaves the second object without a receipt.
    // An intent-aware ledger must recover the original bytes across takeover.
    assert.equal(await state.getChunk(job.id,1),null);
    const hasIntents=typeof state.getIntent==='function';
    const intent=hasIntents ? await state.getIntent(job.id,1) : null;
    if (hasIntents) {
      assert.equal(typeof intent,'string');
      const page=JSON.parse(intent);
      assert.equal(page.jobId,job.id);
      assert.equal(page.ordinal,1);
      assert.equal(page.fence,stale.fence);
    }
    assert.equal(await state.claim(job.id,'replacement',clock(),300),null);
    await assert.rejects(streamExport(job.id,bearer,{state,reader,objects}),/export unavailable/);
    // Only the disposable ledger advances to lease expiry.
    const expiry=await db.prepare("UPDATE export_jobs SET claim_expires=? WHERE id=? AND status='running' AND fence=?")
      .bind(clock(),job.id,stale.fence).run();
    assert.equal(expiry.meta.changes,1);
    const next=await state.claim(job.id,'replacement',clock(),300);
    assert.equal(next.fence,stale.fence+1);
    const claim={owner:next.claimOwner,fence:next.fence};
    await assert.rejects(runExport(job.id,{state,reader,objects,claim:stale,clock}),/claim lost/);
    assert.equal((await runExport(job.id,{state,reader,objects,claim,clock})).status,'ready');
    assert.deepEqual(await state.getChunk(job.id,0),first);
    const second=await state.getChunk(job.id,1);
    // Page provenance and authority to publish the manifest are distinct.
    assert.equal(second.fence,hasIntents ? stale.fence : claim.fence);
    assert.equal(second.key,`${job.id}/attempts/${second.fence}/chunks/1`);
    if (hasIntents) {
      assert.equal(second.digest,createHash('sha256').update(intent).digest('hex'));
      assert.equal(await state.getIntent(job.id,1),null);
    }
    const ready=await state.get(job.id);
    assert.equal(ready.status,'ready');
    assert.equal(ready.fence,claim.fence);
    assert.equal(ready.manifest.key,`${job.id}/attempts/${claim.fence}/manifest`);
    assert.equal(second.count,1);
    assert.deepEqual(await new Response(await streamExport(job.id,bearer,{state,reader,objects})).json(),
      Array.from({length:101},(_,i)=>({id:`allowed-${i+1}`})));
    await db.prepare("DELETE FROM permissions WHERE credential_id='owner' AND action='export'").run();
    await assert.rejects(streamExport(job.id,bearer,{state,reader,objects}),/denied/);
    console.log('PASS explicit takeover after simulated lease expiry, stale owner fenced, 101 rows and revocation checked');
  } else {
    let status;
    for(let i=0;i<150;i++) {
      status=await (await worker.fetch(new Request(url))).json();
      if(status.status==='complete'||status.status==='errored') break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    if (status.status!=='complete') {
      console.log(`BLOCKED local Workflow did not complete within 15 seconds after runtime restart (status ${status.status})`);
      // Diagnose the persisted checkpoint without nudging the Workflow or
      // granting a replacement lease. Keep identifiers and page bodies private.
      const current=await state.get(job.id);
      const second=await state.getChunk(job.id,1);
      console.log(JSON.stringify({ledgerStatus:current.status,
        leaseActive:current.claimExpires>Math.floor(Date.now()/1000),
        sameFence:current.fence===original.fence,
        firstCount:(await state.getChunk(job.id,0))?.count ?? 0,
        secondCommitted:second!==null,
        secondIntentPending:(await state.getIntent(job.id,1))!==null,
      }));
      process.exitCode=2;
    } else {
      assert.equal((await exportState(db).get(job.id)).status,'ready');
      const ready=await state.get(job.id);
      assert.equal(ready.fence,original.fence);
      assert.deepEqual(await new Response(await streamExport(job.id,`Bearer ${token}`,{
        state,reader:privateExportReader(await mf.getWorker('core'),`Bearer ${token}`),
        objects:r2Objects(await mf.getR2Bucket('EXPORTS','t06-workflow')),
      })).json(),Array.from({length:101},(_,i)=>({id:`allowed-${i+1}`})));
      console.log(resumeControl ? 'PASS explicit pause/resume control after persisted retry and restart' : 'PASS automatic local Workflow runtime restart after page checkpoint and lost acknowledgement');
    }
  }
} finally {await mf?.dispose();await rm(directory,{recursive:true,force:true});}
