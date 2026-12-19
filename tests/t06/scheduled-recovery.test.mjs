import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {exportState} from '../../workers/core/export-state.mjs';
import {scheduledRecovery} from '../../workers/export/scheduled-recovery.mjs';

function adapter(db) {
  return {prepare(sql) { return {bind(...args) { const stmt=db.prepare(sql); return {
    async first() { return stmt.get(...args) ?? null; },
    async all() { return {results:stmt.all(...args)}; },
    async run() { return {meta:{changes:Number(stmt.run(...args).changes)}}; },
  }; }}; }};
}

test('scheduled recovery preserves lease-expired work and only abandons explicit retained jobs without active claims', async () => {
  const db=new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE runs(run_id TEXT PRIMARY KEY)');
    for(const path of ['schema.sql','migrations/0008_export_jobs.sql','migrations/0009_export_page_intents.sql','migrations/0012_export_retention.sql']) db.exec(readFileSync(new URL(`../../workers/core/${path}`,import.meta.url),'utf8'));
    db.exec("INSERT INTO credentials VALUES ('owner','fixture',0,9999999999),('other','fixture2',0,9999999999); INSERT INTO permissions VALUES ('owner','one','read'),('owner','one','export'),('other','one','read'),('other','one','export');");
    const state=exportState(adapter(db));
    async function seed(principal,requestId,ttl) {
      const job=await state.admit({principal,requestId,bounds:{experimentIds:['one']},fields:['id'],maxPages:1});
      const claim=await state.claim(job.id,'old',10,ttl);
      await state.putIntent(job.id,0,JSON.stringify({fence:claim.fence,rows:['private']}),'old',claim.fence,11);
      return {job,claim};
    }
    const recover=await seed('owner','recover',10), expired=await seed('owner','expired',10), active=await seed('owner','active',100), foreign=await seed('other','foreign',10);
    db.prepare('INSERT INTO export_retention VALUES (?,?)').run(expired.job.id,30);
    db.prepare('INSERT INTO export_retention VALUES (?,?)').run(active.job.id,30);
    const starts=[];
    const tick=now=>scheduledRecovery({state,principal:'owner',now,limit:10,start:async id=>starts.push(id)});
    assert.deepEqual(await tick(20),{abandoned:0,attempted:2,failed:0});
    assert.ok(starts.includes(recover.job.id));
    assert.ok(await state.getIntent(recover.job.id,0));
    assert.equal(await state.claim(expired.job.id,'too-late',30,10),null);
    assert.deepEqual(await tick(30),{abandoned:1,attempted:1,failed:0});
    assert.equal(await state.getIntent(expired.job.id,0),null);
    assert.equal(await state.claim(expired.job.id,'late',31,10),null);
    await assert.rejects(state.assertClaim(expired.job.id,'old',expired.claim.fence,11),/claim lost/);
    assert.ok(await state.getIntent(active.job.id,0));
    assert.ok(await state.getIntent(foreign.job.id,0));
    assert.deepEqual(await tick(30),{abandoned:0,attempted:1,failed:0});
    const resumed=await state.claim(recover.job.id,'new',31,10);
    assert.equal(resumed.fence,recover.claim.fence+1);
    await assert.rejects(state.assertClaim(recover.job.id,'old',recover.claim.fence,11),/claim lost/);
  } finally { db.close(); }
});

test('a lost wakeup reply cannot displace a live holder or duplicate takeover at expiry', async () => {
  const db=new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE runs(run_id TEXT PRIMARY KEY)');
    for(const path of ['schema.sql','migrations/0008_export_jobs.sql','migrations/0009_export_page_intents.sql','migrations/0012_export_retention.sql']) db.exec(readFileSync(new URL(`../../workers/core/${path}`,import.meta.url),'utf8'));
    db.exec("INSERT INTO credentials VALUES ('owner','fixture',0,9999999999); INSERT INTO permissions VALUES ('owner','one','read'),('owner','one','export');");
    const state=exportState(adapter(db));
    const job=await state.admit({principal:'owner',requestId:'lost-wakeup',bounds:{experimentIds:['one']},fields:['id'],maxPages:2});
    const first=await state.claim(job.id,'old',10,10);
    const intent=JSON.stringify({fence:first.fence,rows:['private']});
    await state.putIntent(job.id,0,intent,'old',first.fence,11);
    const claims=[];
    const wake=now=>scheduledRecovery({state,principal:'owner',now,limit:1,start:async id=>{
      const claim=await state.claim(id,'replacement',now,10);
      if (!claim) return;
      claims.push([id,claim.fence]);
      throw Error('reply lost after claim');
    }});
    const idle={attempted:0,failed:0,abandoned:0};
    assert.deepEqual(await wake(19),idle);
    await state.assertClaim(job.id,'old',first.fence,19);
    const ticks=await Promise.all([wake(20),wake(20)]);
    assert.equal(ticks.reduce((sum,r)=>sum+r.failed,0),1);
    assert.deepEqual(claims,[[job.id,first.fence+1]]);
    assert.deepEqual(await wake(29),idle);
    await state.assertClaim(job.id,'replacement',first.fence+1,29);
    await assert.rejects(state.assertClaim(job.id,'old',first.fence,20),/claim lost/);
    assert.equal(await state.getIntent(job.id,0),intent);
    assert.deepEqual(await wake(30),{attempted:1,failed:1,abandoned:0});
    assert.deepEqual(claims,[[job.id,first.fence+1],[job.id,first.fence+2]]);
    await assert.rejects(state.assertClaim(job.id,'replacement',first.fence+1,30),/claim lost/);
    assert.equal(await state.getIntent(job.id,0),intent);
  } finally { db.close(); }
});

test('scheduled events rotate a bounded backlog and resume the same export after restart', async () => {
  const {mkdtempSync, rmSync} = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const {default:worker} = await import('./scheduled-worker.mjs');
  const {runExport} = await import('../../workers/export/local-workflow.mjs');
  const dir=mkdtempSync(join(tmpdir(),'tenjin-schedule-'));
  let db;
  try {
    const path=join(dir,'ledger.sqlite');
    db=new DatabaseSync(path); db.exec('CREATE TABLE runs(run_id TEXT PRIMARY KEY)');
    for(const file of ['schema.sql','migrations/0008_export_jobs.sql','migrations/0009_export_page_intents.sql','migrations/0012_export_retention.sql']) db.exec(readFileSync(new URL(`../../workers/core/${file}`,import.meta.url),'utf8'));
    db.exec("INSERT INTO credentials VALUES ('owner','fixture',0,9999999999); INSERT INTO permissions VALUES ('owner','one','read'),('owner','one','export');");
    let state=exportState(adapter(db));
    const jobs=[];
    for(let i=0;i<3;i++) jobs.push(await state.admit({principal:'owner',requestId:`job-${i}`,bounds:{experimentIds:['one']},fields:['id'],maxPages:1}));
    jobs.sort((a,b)=>a.id.localeCompare(b.id));
    const first=await state.claim(jobs[1].id,'old',10,10);
    const encoder=new TextEncoder();
    const rows=[{id:'kept'}];
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify(rows)))),b=>b.toString(16).padStart(2,'0')).join('');
    await state.putIntent(jobs[1].id,0,JSON.stringify({version:1,jobId:jobs[1].id,fence:first.fence,ordinal:0,bounds:jobs[1].bounds,fields:['id'],cursor:null,next:null,rows,rowsDigest:digest}),'old',first.fence,11);
    // Keep the first sorted job failing; rotating cursor must still reach the others.
    const attempted=[];
    const tick=(now,start)=>worker.scheduled({cron:'* * * * *',scheduledTime:now*1000},{state,principal:'owner',limit:1,start});
    const start=async id=>{attempted.push(id); throw Error('simulated unavailable workflow');};
    await Promise.all([tick(20,start),tick(20,start)]); db.close(); db=new DatabaseSync(path); state=exportState(adapter(db));
    await tick(21,start);
    assert.deepEqual(attempted.slice().sort(),jobs.map(j=>j.id));
    assert.ok(await state.getIntent(jobs[1].id,0));
    await assert.rejects(state.assertClaim(jobs[1].id,'old',first.fence,21),/claim lost/);
    // Fixture start is idempotent: a duplicate tick sees the ready ledger and
    // does not start another attempt. Recover one interrupted job from intent.
    const objects=new Map();
    const store={async putIfAbsent(k,v){if(!objects.has(k)) objects.set(k,v);},async get(k){return objects.get(k)??null;}};
    let launches=0;
    const recover=async id=>{
      if(id!==jobs[1].id) return;
      if((await state.get(id)).status==='ready') return;
      const claim=await state.claim(id,'recovery',30,100);
      if(!claim) return;
      launches++;
      await runExport(id,{state,claim:{owner:'recovery',fence:claim.fence},clock:()=>31,reader:{async authorize(){},async page(){throw Error('intent must be reused');}},objects:store});
    };
    for(let i=0;i<6;i++) await tick(30+i,recover);
    assert.equal(launches,1); assert.equal((await state.get(jobs[1].id)).status,'ready');
    assert.equal((await state.getChunk(jobs[1].id,0)).fence,first.fence);
  } finally { db?.close(); rmSync(dir,{recursive:true,force:true}); }
});
