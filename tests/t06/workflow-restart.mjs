import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {installControls,claimScheduled} from './workflow-claims.mjs';
import {recoveryDiagnostics} from '../../workers/export/recovery-diagnostics.mjs';
import {exportState} from '../../workers/core/export-state.mjs';
import {runExport,streamExport} from '../../workers/export/local-workflow.mjs';
import {r2Objects} from '../../workers/export/r2-objects.mjs';
import {privateExportReader} from '../../workers/export/private-access.mjs';
if (!process.env.MINIFLARE_MODULE || process.env.TENJIN_R2_LIVE!=='0') throw Error('local Miniflare and TENJIN_R2_LIVE=0 required');
const {Miniflare}=await import(pathToFileURL(process.env.MINIFLARE_MODULE).href);
// This diagnostic only varies observation timing for the persisted retry.
const quietRestart=process.env.TENJIN_LOCAL_QUIET_RESTART==='1';
if (quietRestart) assert.equal(process.argv[2],'--retry-boundary','quiet restart requires --retry-boundary');
const watch=['restart','retry','paused','revoked'].find(mode=>process.argv[2]==='--watchdog-'+mode);
const takeover=process.argv[2]==='--takeover';
const paused=process.argv[2]==='--scheduled-paused';
const failedRepairs=process.argv[2]==='--scheduled-repeat' ? 3 : 0;
const pauseAt=['before-claim','after-claim','before-ready'].find(phase=>process.argv[2]==='--pause-'+phase);
const scheduled=!!pauseAt || failedRepairs>0 || paused || process.argv[2]==='--scheduled-recovery';
const uninterrupted=process.argv[2]==='--uninterrupted';
const retryBoundary=(!!watch && watch!=='restart') || scheduled || uninterrupted || ['--retry-boundary','--resume-control','--overdue-restart'].includes(process.argv[2]);
const resumeControl=process.argv[2]==='--resume-control';
const overdueRestart=process.argv[2]==='--overdue-restart';
assert.equal(process.argv.length,(watch || takeover || retryBoundary) ? 3 : 2);
const files=['tests/t06/workflow-worker.mjs','tests/t06/workflow-claims.mjs','workers/core/export-claims.mjs','workers/core/export-authority.mjs','workers/export/recovery-orchestrator.mjs','workers/export/recovery-diagnostics.mjs','workers/core/export-state.mjs','workers/export/scheduled-recovery.mjs','workers/export/local-workflow.mjs','workers/export/r2-objects.mjs','workers/export/private-access.mjs','tests/t06/access-core-worker.mjs','workers/core/export-access.mjs'];
if (watch) files.push('tests/t06/watchdog-worker.mjs');
const modules=Object.fromEntries(await Promise.all(files.map(async file=>[file,{type:'esm',contents:await readFile(file,'utf8') }])));
const directory=await mkdtemp(join(tmpdir(),'tenjin-workflow-restart-'));
const token='fixture-workflow-owner-token-123456';
const config={host:'127.0.0.1',resourcePersistencePath:directory,workers:[
  {config:{name:'t06-workflow',compatibilityDate:'2026-12-06',manifest:{mainModule:'tests/t06/workflow-worker.mjs',modules},exports:{ExportFixture:{type:'workflow',name:'t06-export-workflow'}},env:{DB:{type:'d1',id:'t06-wf-db'},EXPORTS:{type:'r2',name:'t06-wf-r2'},CORE:{type:'worker',worker:'core'},FIXTURE_BEARER:{type:'text',value:`Bearer ${token}`},PAUSE_AT:{type:'text',value:pauseAt ?? 'off'},FAIL_REPLACEMENTS:{type:'text',value:String(failedRepairs)},RECOVER_EXPIRED:{type:'text',value:scheduled?'yes':'no'},RETRY_DELAY:{type:'text',value:retryBoundary?'10 seconds':'1 second'}}}},
  {config:{name:'core',compatibilityDate:'2026-12-06',manifest:{mainModule:'tests/t06/access-core-worker.mjs',modules},env:{DB:{type:'d1',id:'t06-wf-db'}}}},
]};
function retrySnapshot() {
  const probe=spawnSync('python3',['tests/t06/workflow-retry-probe.py',directory,'--timing'],{encoding:'utf8'});
  if (probe.status===1) return null;
  assert.equal(probe.status,0,'retry metadata unavailable');
  return JSON.parse(probe.stdout);
}
if (watch) {
  const local=config.workers[0].config;
  local.manifest.mainModule='tests/t06/watchdog-worker.mjs';
  local.exports.ExportWatchdog={type:'durable-object',storage:'sqlite'};
  local.env.WATCH={type:'durable-object',worker:local.name,exportName:'ExportWatchdog'};
  local.env.RECOVER_EXPIRED.value='yes';
}
let mf, beforeRestart, intentBefore, readyAt, firstRead;
try {
  mf=new Miniflare(config);
  let db=await mf.getD1Database('DB','t06-workflow');
  await db.prepare('CREATE TABLE runs(run_id TEXT PRIMARY KEY,experiment_id TEXT NOT NULL,user_id TEXT NOT NULL,start_time INTEGER NOT NULL,run_name TEXT NOT NULL)').run();
  for (const file of ['workers/core/schema.sql','workers/core/migrations/0008_export_jobs.sql','workers/core/migrations/0009_export_page_intents.sql','workers/core/migrations/0012_export_retention.sql']) {
    const sql=(await readFile(file,'utf8')).replace(/^\s*--.*$/gm,'');
    await db.batch(sql.match(/\s*(?:CREATE TRIGGER\b[\s\S]*?\bEND|[^;]+);/g).map(s=>db.prepare(s)));
  }
  if (scheduled || watch) await installControls(db);
  if (watch) await db.batch([
    db.prepare('CREATE TABLE fixture_alarm(job_id TEXT, due INTEGER, finished INTEGER, result TEXT)'),
    db.prepare('CREATE TABLE fixture_publication(job_id TEXT, at INTEGER)'),
    db.prepare(`CREATE TRIGGER fixture_published AFTER INSERT ON fixture_ready BEGIN
      INSERT INTO fixture_publication VALUES(NEW.job_id,CAST(unixepoch('subsec')*1000 AS INTEGER)); END`),
  ]);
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
  const start=authorization=>worker.fetch(new Request(url,{method:'POST',headers:{authorization}}));
  if (watch) assert.equal((await start('Bearer wrong')).status,404);
  if (watch) {
    for (let attempt=0;attempt<2;attempt++) assert.equal((await start('Bearer '+token)).status,200);
  } else assert.equal((await worker.fetch(new Request(url,{method:'POST'}))).status,200);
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
      const retry=retrySnapshot();
      if (retry?.pending && !retry.due && retry.attempts===1) { beforeRestart=retry; observed=true; break; }
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    assert.equal(observed,true,'persisted retry boundary not observed');
    console.log('PASS persisted attempt failure and retry queue before interruption boundary');
  }
  const first=await exportState(db).getChunk(job.id,0);
  assert.equal(first.count,100);
  const original=await exportState(db).get(job.id);
  assert.equal(original.status,'running');
  if (watch) {
    const state=exportState(db);
    intentBefore=await state.getIntent(job.id,1);
    assert.equal(typeof intentBefore,'string');
    assert.equal(await state.getChunk(job.id,1),null);
    assert.equal(original.fence,1);
    if (watch==='paused') assert.equal((await worker.fetch(new Request(url+'&desired=paused',
      {method:'PATCH',headers:{authorization:'Bearer '+token,'if-match':'"0"'}}))).status,200);
    if (watch==='revoked') await db.prepare("UPDATE credentials SET revoked=1 WHERE id='owner'").run();
  }
  if (!uninterrupted) {
    await mf.dispose(); mf=null;
    if (overdueRestart) {
      // Let the persisted retry become due while the runtime is stopped.
      // Do not invoke the Workflow, mutate its state or advance the clock.
      let due=false;
      for (let i=0;i<150;i++) {
        const retry=retrySnapshot();
        if (retry?.pending && retry.due) {due=true;break;}
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      assert.equal(due,true,'persisted retry did not become due while stopped');
      console.log('PASS persisted retry became due while local runtime stopped');
    }
    mf=new Miniflare(config);
    if (watch) {
      await mf.ready;
      readyAt=Date.now();
      // No operator tick, binding read, status poll or lease edit after restart.
      await new Promise(resolve=>setTimeout(resolve,19000));
      firstRead=Date.now();
    }
    if (quietRestart) {
      // Wait for runtime startup only. Leave the D1 binding, status endpoint
      // and Workflow untouched until the persisted due time has passed.
      await mf.ready;
      const wait=Math.max(0,beforeRestart.deadlineMs-Date.now()+2000);
      assert.ok(wait<=13000,'unexpected retry deadline');
      await new Promise(resolve=>setTimeout(resolve,wait));
      const quiet=retrySnapshot();
      assert.equal(quiet?.deadlineMs,beforeRestart.deadlineMs);
      assert.ok(quiet.due);
      console.log(JSON.stringify({event:'before-binding-read',quiet}));
    }
    db=await mf.getD1Database('DB','t06-workflow');
    worker=await mf.getWorker('t06-workflow');
  }
  let state=exportState(db);
  if (resumeControl) await worker.fetch(new Request(url,{method:'PATCH'}));
  assert.deepEqual(await state.getChunk(job.id,0),first);
  if (watch) {
    await (await import('./watchdog-check.mjs')).checkWatchdog({mf,db,original,first,intent:intentBefore,
      mode:watch,bearer:'Bearer '+token,readyAt,firstRead});
  } else if (scheduled) {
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
    let reader=privateExportReader(await mf.getWorker('core'),`Bearer ${token}`);
    let objects=r2Objects(await mf.getR2Bucket('EXPORTS','t06-workflow'));
    await assert.rejects(streamExport(job.id,`Bearer ${token}`,{state,reader,objects}),/export unavailable/);
    let previous=original;
    const superseded=[original];
    const change=(desired,version)=>worker.fetch(new Request(url+'&desired='+desired,{
      method:'PATCH',headers:{'if-match':'"'+version+'"',authorization:`Bearer ${token}`},
    }));
    if (paused || pauseAt) {
      const unauthorized=await worker.fetch(new Request(url+'&desired=paused',{method:'PATCH',headers:{'if-match':'"0"'}}));
      assert.equal(unauthorized.status,404);
      await db.prepare("DELETE FROM permissions WHERE credential_id='owner' AND experiment_id='one' AND action='export'").run();
      assert.equal((await change('paused',0)).status,409);
      assert.deepEqual(await recoveryDiagnostics(db).get(job.id),{desired:'running',version:0});
      await db.prepare("INSERT INTO permissions VALUES ('owner','one','export')").run();
    }
    if (paused) {
      const response=await change('paused',0);
      assert.equal((await response.json()).desired,'paused');
    }
    await new Promise(resolve=>setTimeout(resolve,original.claimExpires*1000-Date.now()+100));
    if (!paused) {
      // Stale snapshots cannot take ownership even when the lease has expired.
      for (const override of [{owner:'other'},{version:1},{fence:original.fence+1}]) {
        const expected={owner:original.claimOwner,fence:original.fence,version:0,...override};
        assert.equal(await claimScheduled(db,job.id,job.id+'-recovery-'+expected.fence,clock(),300,expected),null);
      }
      assert.deepEqual(await state.get(job.id),original);
    }
    await Promise.all([tick(),tick()]);
    if (paused || pauseAt) {
      const replacement=job.id+'-recovery-'+original.fence;
      const claimed=pauseAt==='after-claim' || pauseAt==='before-ready';
      if (pauseAt) {
        const barrier=()=>db.prepare('SELECT phase FROM fixture_barrier WHERE job_id=?').bind(job.id).first();
        for (let i=0;i<200 && !await barrier();i++) await new Promise(resolve=>setTimeout(resolve,25));
        assert.equal((await barrier())?.phase,pauseAt);
        const atPause=await state.get(job.id);
        assert.equal(atPause.fence,original.fence+Number(claimed));
        assert.equal(atPause.claimOwner,claimed ? replacement : original.claimOwner);
        if (claimed) superseded.push(atPause);
        assert.equal((await change('paused',0)).status,200);
        const status=async()=>(await (await worker.fetch(new Request('http://local.test/?id='+replacement))).json()).status;
        for (let i=0;i<150 && await status()!=='errored';i++) await new Promise(resolve=>setTimeout(resolve,50));
        assert.equal(await status(),'errored');
      }
      assert.notEqual((await (await worker.fetch(new Request(url))).json()).status,'complete');
      const controls=recoveryDiagnostics(db);
      assert.deepEqual(await controls.get(job.id),{desired:'paused',version:1});
      const held=await state.get(job.id);
      assert.equal(held.status,'running');
      assert.equal(held.fence,original.fence+Number(claimed)+1);
      assert.equal(held.claimExpires,0);
      assert.equal(held.manifest,null);
      assert.equal((await change('running',0)).status,409);
      assert.equal((await worker.fetch(new Request(url+'&desired=running',{method:'PATCH',headers:{authorization:`Bearer ${token}`}}))).status,400);
      const delayed={owner:held.claimOwner,fence:held.fence,version:1};
      assert.equal(await claimScheduled(db,job.id,job.id+'-recovery-'+held.fence,clock(),300,delayed),null);
      await Promise.all([tick(),tick()]);
      assert.deepEqual(await state.get(job.id),held);
      assert.deepEqual(await state.getChunk(job.id,0),first);
      if (pauseAt==='before-ready') {
        assert.equal((await state.getChunk(job.id,1)).count,1);
        assert.equal(await state.getIntent(job.id,1),null);
      } else {
        assert.equal(await state.getIntent(job.id,1),intent);
        assert.equal(await state.getChunk(job.id,1),null);
      }
      assert.equal(await db.prepare('SELECT count(*) AS n FROM fixture_ready').first('n'),0);
      await assert.rejects(streamExport(job.id,`Bearer ${token}`,{state,reader,objects}),/export unavailable/);
      console.log('PASS durable pause held through duplicate ticks and denied publication:',pauseAt ?? 'already-paused');
      if (pauseAt) {
        // A second pause invalidates an old resume command. Lose the next
        // successful resume response and restart before any recovery tick.
        assert.equal((await change('running',1)).status,200);
        assert.equal((await change('paused',2)).status,200);
        assert.equal((await change('running',1)).status,409);
        assert.deepEqual(await controls.get(job.id),{desired:'paused',version:3});
        await tick();
        previous=await state.get(job.id);
        assert.equal(previous.fence,held.fence+1);
        const lost=await change('running',3);
        await lost.body?.cancel();
        await mf.dispose(); mf=null;
        mf=new Miniflare(config);
        db=await mf.getD1Database('DB','t06-workflow');
        worker=await mf.getWorker('t06-workflow');
        state=exportState(db);
        reader=privateExportReader(await mf.getWorker('core'),`Bearer ${token}`);
        objects=r2Objects(await mf.getR2Bucket('EXPORTS','t06-workflow'));
        assert.deepEqual(await recoveryDiagnostics(db).get(job.id),{desired:'running',version:4});
        assert.notEqual((await (await worker.fetch(new Request(url))).json()).status,'complete');
        assert.equal((await change('running',3)).status,409);
        const stale={owner:previous.claimOwner,fence:previous.fence,version:3};
        assert.equal(await claimScheduled(db,job.id,job.id+'-recovery-'+previous.fence,clock(),300,stale),null);
        assert.equal(await claimScheduled(db,job.id,replacement,clock(),300,
          {owner:original.claimOwner,fence:original.fence,version:0}),null);
        assert.deepEqual(await state.get(job.id),previous);
        await assert.rejects(streamExport(job.id,`Bearer ${token}`,{state,reader,objects}),/export unavailable/);
        await Promise.all([tick(),tick()]);
      }
    }
    if (!paused) {
      for (let failure=1;failure<=failedRepairs;failure++) {
        // Every injected crash occurs after its claim and before intent use.
        const failedId=job.id+'-recovery-'+previous.fence;
        const failedStatus=async()=>(await (await worker.fetch(new Request('http://local.test/?id='+failedId))).json()).status;
        for(let i=0;i<50 && await failedStatus()!=='errored';i++) await new Promise(resolve=>setTimeout(resolve,50));
        assert.equal(await failedStatus(),'errored');
        previous=await state.get(job.id);
        assert.equal(previous.fence,original.fence+failure);
        assert.equal(previous.claimOwner,failedId);
        for (const prior of superseded) {
          await assert.rejects(state.assertClaim(job.id,prior.claimOwner,prior.fence,clock()),/claim lost/);
        }
        superseded.push(previous);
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
      assert.equal(await db.prepare('SELECT count(*) AS n FROM fixture_ready').first('n'),1);
      for (const prior of superseded) {
        await assert.rejects(state.assertClaim(job.id,prior.claimOwner,prior.fence,clock()),/claim lost/);
      }
      assert.equal(ready.manifest.key,`${job.id}/attempts/${ready.fence}/manifest`);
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
      if (failedRepairs) console.log('PASS consecutive failed repairs fenced:',failedRepairs);
      if (pauseAt) console.log('PASS durable resume after lost response, stale controls and runtime restart');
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
    // Isolate status polling from runtime recovery. Leave the restarted
    // Workflow alone past the ten-second retry deadline. Inspect only its
    // read-only retry journal before the first status request.
    if (quietRestart) {
      // Report again after the binding read, before any Workflow request.
      const beforeStatus=retrySnapshot();
      assert.ok(beforeStatus?.due,'retry deadline not reached before first status request');
      console.log(JSON.stringify({beforeStatus}));
    }
    let status;
    for(let i=0;i<150;i++) {
      status=await (await worker.fetch(new Request(url))).json();
      if(status.status==='complete'||status.status==='errored') break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    if (retryBoundary) {
      const retry=retrySnapshot();
      assert.ok(retry,'persisted page retry missing after observation');
      console.log(JSON.stringify({uninterrupted,resumeControl,overdueRestart,retry}));
      if (status.status==='complete') {
        assert.equal(retry.successes,1);
        assert.equal(retry.pending,false);
      }
    }
    if (status.status!=='complete') {
      console.log(`BLOCKED local Workflow did not complete in observation window (status ${status.status})`);
      // Diagnose the persisted checkpoint without nudging the Workflow or
      // granting a replacement lease. Keep identifiers and page bodies private.
      const current=await state.get(job.id);
      if (current.status!=='ready') {
        await assert.rejects(streamExport(job.id,`Bearer ${token}`,{
          state,reader:privateExportReader(await mf.getWorker('core'),`Bearer ${token}`),
          objects:r2Objects(await mf.getR2Bucket('EXPORTS','t06-workflow')),
        }),/export unavailable/);
      }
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
      console.log(uninterrupted ? 'PASS uninterrupted retry with 101 rows' : resumeControl ? 'PASS explicit pause/resume control after persisted retry and restart' : 'PASS automatic local Workflow runtime restart after page checkpoint and lost acknowledgement');
    }
  }
} finally {await mf?.dispose();await rm(directory,{recursive:true,force:true});}
