import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {exportState} from '../../workers/core/export-state.mjs';
import {runExport, downloadExport} from '../../workers/export/local-workflow.mjs';

function adapter(sqlite) {
  return {prepare(sql) { return {bind(...args) { const stmt=sqlite.prepare(sql); return {
    async first() { return stmt.get(...args) ?? null; },
    async run() { return {meta:{changes:Number(stmt.run(...args).changes)}}; },
  }; }}; }};
}
function seedAccess(sqlite) {
  sqlite.exec(readFileSync(new URL('../../workers/core/schema.sql',import.meta.url),'utf8'));
  sqlite.exec("INSERT INTO credentials VALUES ('owner','fixture',0,9999999999); INSERT INTO permissions VALUES ('owner','one','read'),('owner','one','export');");
}

test('durable admission deduplicates and stale claims cannot publish', async () => {
  const dir=mkdtempSync(join(tmpdir(),'tenjin-export-db-'));
  let db;
  try {
    db=new DatabaseSync(join(dir,'fixture.sqlite'));
    db.exec('CREATE TABLE runs(run_id TEXT PRIMARY KEY)');
    seedAccess(db);
    db.exec(readFileSync(new URL('../../workers/core/migrations/0008_export_jobs.sql',import.meta.url),'utf8'));
    db.exec(readFileSync(new URL('../../workers/core/migrations/0009_export_page_intents.sql',import.meta.url),'utf8'));
    db.exec(readFileSync(new URL('../../workers/core/migrations/0012_export_retention.sql',import.meta.url),'utf8'));
    let state=exportState(adapter(db));
    const input={principal:'owner',requestId:'req',bounds:{upper:3,experimentIds:['one']},fields:['id'],maxPages:4};
    const [job,duplicate]=await Promise.all([state.admit(input),state.admit(input)]);
    assert.equal(job.id,duplicate.id);
    await assert.rejects(state.admit({...input,fields:['other']}),/conflict/);
    const first=await state.claim(job.id,'worker1',10,5);
    assert.equal(await state.claim(job.id,'worker2',14,5),null);
    db.close();
    db=new DatabaseSync(join(dir,'fixture.sqlite'));
    state=exportState(adapter(db));
    const second=await state.claim(job.id,'worker2',15,5);
    assert.equal(second.fence,first.fence+1);
    const manifest={key:'manifest',digest:'abc',size:10};
    await assert.rejects(state.markReady(job.id,manifest,'worker1',first.fence,16),/claim lost/);
    assert.equal(await state.markReady(job.id,manifest,'worker2',second.fence,16),true);
    assert.equal(await state.markReady(job.id,manifest,'worker2',second.fence,16),true);
    db.exec("DELETE FROM permissions WHERE credential_id='owner' AND action='export'");
    await assert.rejects(state.markReady(job.id,manifest,'worker2',second.fence,16),/claim lost/);
    db.exec("INSERT INTO permissions VALUES ('owner','one','export')");
    await assert.rejects(state.markReady(job.id,{...manifest,digest:'bad'},'worker2',second.fence,16),/claim lost/);
    assert.equal((await state.get(job.id)).status,'ready');
  } finally {
    db?.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

test('old claimant cannot publish or contaminate the new claimant after source change', async () => {
  const sqlite=new DatabaseSync(':memory:');
  try {
    sqlite.exec('CREATE TABLE runs(run_id TEXT PRIMARY KEY)');
    seedAccess(sqlite);
    sqlite.exec(readFileSync(new URL('../../workers/core/migrations/0008_export_jobs.sql',import.meta.url),'utf8'));
    sqlite.exec(readFileSync(new URL('../../workers/core/migrations/0009_export_page_intents.sql',import.meta.url),'utf8'));
    sqlite.exec(readFileSync(new URL('../../workers/core/migrations/0012_export_retention.sql',import.meta.url),'utf8'));
    const state=exportState(adapter(sqlite));
    const job=await state.admit({principal:'owner',requestId:'req',bounds:{upper:2,experimentIds:['one']},fields:['id'],maxPages:2});
    const old=await state.claim(job.id,'old',10,5);
    let time=11, value=1;
    const records=new Map();
    const objects={async get(k){return records.get(k)??null;},async putIfAbsent(k,v){if(records.has(k))return false;records.set(k,v.slice());return true;}};
    const reader={async authorize(){}, async page(){return {rows:[{id:value}],next:null};}};
    let release, waiting;
    const held=new Promise(resolve=>{release=resolve;});
    const inFlight=new Promise(resolve=>{waiting=resolve;});
    const stale=runExport(job.id,{state,reader,objects,claim:{owner:'old',fence:old.fence},clock:()=>time},{afterClaimBeforePut(){waiting();return held;}});
    await inFlight;
    time=15;
    const current=await state.claim(job.id,'new',time,10);
    value=99;
    release();
    await assert.rejects(stale,/claim lost/);
    await runExport(job.id,{state,reader,objects,claim:{owner:'new',fence:current.fence},clock:()=>time});
    assert.equal((await state.get(job.id)).status,'ready');
    assert.equal((await state.getChunk(job.id,0)).fence,old.fence);
    const chunks=await downloadExport(job.id,'owner',{state,reader,objects});
    assert.deepEqual(JSON.parse(new TextDecoder().decode(chunks[0])),[{id:1}]);
    assert.ok(records.has(`${job.id}/attempts/${old.fence}/chunks/0`));
  } finally {sqlite.close();}
});

test('new claimant reuses a committed old-fence page after the source changes', async () => {
  const sqlite=new DatabaseSync(':memory:');
  try {
    sqlite.exec('CREATE TABLE runs(run_id TEXT PRIMARY KEY)');
    seedAccess(sqlite);
    sqlite.exec(readFileSync(new URL('../../workers/core/migrations/0008_export_jobs.sql',import.meta.url),'utf8'));
    sqlite.exec(readFileSync(new URL('../../workers/core/migrations/0009_export_page_intents.sql',import.meta.url),'utf8'));
    sqlite.exec(readFileSync(new URL('../../workers/core/migrations/0012_export_retention.sql',import.meta.url),'utf8'));
    const state=exportState(adapter(sqlite));
    const job=await state.admit({principal:'owner',requestId:'req',bounds:{upper:2,experimentIds:['one']},fields:['id'],maxPages:3});
    const old=await state.claim(job.id,'old',10,5);
    let time=11, first=1, reads=0;
    const records=new Map();
    const objects={async get(k){return records.get(k)??null;},async putIfAbsent(k,v){if(records.has(k))return false;records.set(k,v.slice());return true;}};
    const reader={async authorize(){},async page(_job,cursor){reads++; return cursor===null ? {rows:[{id:first}],next:1} : {rows:[{id:2}],next:null};}};
    await assert.rejects(runExport(job.id,{state,reader,objects,claim:{owner:'old',fence:old.fence},clock:()=>time},{afterChunk(){throw Error('interrupted');}}),/interrupted/);
    assert.equal(reads,1);
    const receipt=await state.getChunk(job.id,0);
    assert.equal(receipt.fence,old.fence);
    time=15; first=99;
    const current=await state.claim(job.id,'new',time,10);
    await runExport(job.id,{state,reader,objects,claim:{owner:'new',fence:current.fence},clock:()=>time});
    assert.equal(reads,2);
    const chunks=await downloadExport(job.id,'owner',{state,reader,objects});
    assert.deepEqual(JSON.parse(new TextDecoder().decode(chunks[0])),[{id:1}]);
    assert.equal((await state.getChunk(job.id,1)).fence,current.fence);
  } finally {sqlite.close();}
});

test('takeover adopts the intent for an old-fence object without a receipt', async () => {
  const sqlite=new DatabaseSync(':memory:');
  try {
    sqlite.exec('CREATE TABLE runs(run_id TEXT PRIMARY KEY)');
    seedAccess(sqlite);
    sqlite.exec(readFileSync(new URL('../../workers/core/migrations/0008_export_jobs.sql',import.meta.url),'utf8'));
    sqlite.exec(readFileSync(new URL('../../workers/core/migrations/0009_export_page_intents.sql',import.meta.url),'utf8'));
    sqlite.exec(readFileSync(new URL('../../workers/core/migrations/0012_export_retention.sql',import.meta.url),'utf8'));
    const state=exportState(adapter(sqlite));
    const job=await state.admit({principal:'owner',requestId:'uncommitted',bounds:{upper:2,experimentIds:['one']},fields:['id'],maxPages:2});
    const old=await state.claim(job.id,'old',10,5);
    let time=11, value=1, reads=0;
    const records=new Map();
    const objects={async get(k){return records.get(k)??null;},async putIfAbsent(k,v){if(records.has(k))return false;records.set(k,v.slice());return true;}};
    const reader={async authorize(){},async page(){reads++;return {rows:[{id:value}],next:null};}};
    await assert.rejects(runExport(job.id,{state,reader,objects,claim:{owner:'old',fence:old.fence},clock:()=>time},{afterChunkPut(){throw Error('put acknowledged lost');}}),/put acknowledged lost/);
    assert.ok(records.has(`${job.id}/attempts/${old.fence}/chunks/0`));
    assert.equal(await state.getChunk(job.id,0),null);
    time=15; value=99;
    const current=await state.claim(job.id,'new',time,10);
    await runExport(job.id,{state,reader,objects,claim:{owner:'new',fence:current.fence},clock:()=>time});
    assert.equal(reads,1);
    assert.equal((await state.getChunk(job.id,0)).fence,old.fence);
    const chunks=await downloadExport(job.id,'owner',{state,reader,objects});
    assert.deepEqual(JSON.parse(new TextDecoder().decode(chunks[0])),[{id:1}]);
    assert.ok(records.has(`${job.id}/attempts/${old.fence}/chunks/0`));
  } finally {sqlite.close();}
});

test('restart after intent and before put retains bytes and cursor across takeover', async () => {
  const sqlite=new DatabaseSync(':memory:');
  try {
    sqlite.exec('CREATE TABLE runs(run_id TEXT PRIMARY KEY)'); seedAccess(sqlite);
    for (const migration of ['0008_export_jobs.sql','0009_export_page_intents.sql','0012_export_retention.sql']) sqlite.exec(readFileSync(new URL(`../../workers/core/migrations/${migration}`,import.meta.url),'utf8'));
    let state=exportState(adapter(sqlite)), time=11, reads=0, value=1;
    const job=await state.admit({principal:'owner',requestId:'intent',bounds:{experimentIds:['one']},fields:['id'],maxPages:2});
    const old=await state.claim(job.id,'old',10,5), records=new Map();
    const objects={async get(k){return records.get(k)??null;},async putIfAbsent(k,v){if(records.has(k))return false;records.set(k,v.slice());return true;}};
    const reader={async authorize(){},async page(_job,cursor){reads++;return cursor===null?{rows:[{id:value}],next:'second'}:{rows:[{id:2}],next:null};}};
    await assert.rejects(runExport(job.id,{state,reader,objects,claim:{owner:'old',fence:old.fence},clock:()=>time},{afterIntent(){throw Error('restart');}}),/restart/);
    assert.equal(records.size,0); assert.equal(await state.getChunk(job.id,0),null);
    time=15; value=99; state=exportState(adapter(sqlite));
    const current=await state.claim(job.id,'new',time,10);
    await assert.rejects(state.putIntent(job.id,0,'{}','old',old.fence,time),/claim lost/);
    await runExport(job.id,{state,reader,objects,claim:{owner:'new',fence:current.fence},clock:()=>time});
    assert.equal(reads,2);
    const chunks=await downloadExport(job.id,'owner',{state,reader,objects});
    assert.deepEqual(chunks.map(x=>JSON.parse(new TextDecoder().decode(x))),[[{id:1}],[{id:2}]]);
    assert.equal((await state.getChunk(job.id,0)).next,'second');
  } finally {sqlite.close();}
});

test('revocation between page read and intent write prevents storing rows', async () => {
  const sqlite=new DatabaseSync(':memory:');
  try {
    sqlite.exec('CREATE TABLE runs(run_id TEXT PRIMARY KEY)'); seedAccess(sqlite);
    for (const migration of ['0008_export_jobs.sql','0009_export_page_intents.sql','0012_export_retention.sql']) sqlite.exec(readFileSync(new URL(`../../workers/core/migrations/${migration}`,import.meta.url),'utf8'));
    const state=exportState(adapter(sqlite));
    const job=await state.admit({principal:'owner',requestId:'revoked',bounds:{experimentIds:['one']},fields:['id'],maxPages:1});
    const claim=await state.claim(job.id,'worker',10,10);
    const reader={async authorize(){},async page(){sqlite.exec("DELETE FROM permissions WHERE credential_id='owner' AND action='export'"); return {rows:[{id:'sensitive'}],next:null};}};
    const objects={async get(){return null;},async putIfAbsent(){throw Error('unexpected object write');}};
    await assert.rejects(runExport(job.id,{state,reader,objects,claim:{owner:'worker',fence:claim.fence},clock:()=>11}),/access revoked/);
    assert.equal(await state.getIntent(job.id,0),null);
  } finally {sqlite.close();}
});

test('committed intents are removed and bounded owner cleanup tombstones expired jobs', async () => {
  const sqlite=new DatabaseSync(':memory:');
  try {
    sqlite.exec('CREATE TABLE runs(run_id TEXT PRIMARY KEY)'); seedAccess(sqlite);
    for (const migration of ['0008_export_jobs.sql','0009_export_page_intents.sql','0012_export_retention.sql']) sqlite.exec(readFileSync(new URL(`../../workers/core/migrations/${migration}`,import.meta.url),'utf8'));
    const state=exportState(adapter(sqlite));
    const make=async requestId=>{const job=await state.admit({principal:'owner',requestId,bounds:{experimentIds:['one']},fields:['id'],maxPages:1}); const claim=await state.claim(job.id,'worker',10,10); await state.putIntent(job.id,0,JSON.stringify({fence:claim.fence,rows:['secret']}),'worker',claim.fence,11); return {job,claim};};
    const committed=await make('committed');
    const receipt={fence:committed.claim.fence,key:`${committed.job.id}/attempts/${committed.claim.fence}/chunks/0`};
    await state.commitChunk(committed.job.id,0,receipt,'worker',committed.claim.fence,11);
    assert.equal(await state.getIntent(committed.job.id,0),null);
    await state.commitChunk(committed.job.id,0,receipt,'worker',committed.claim.fence,11);
    const a=await make('abandoned-a'), b=await make('abandoned-b');
    sqlite.exec("INSERT INTO export_retention SELECT id,20 FROM export_jobs");
    assert.equal(await state.abandonExpired('other',20,1),0);
    assert.equal(await state.abandonExpired('owner',19,1),0);
    assert.equal(await state.abandonExpired('owner',20,1),1);
    assert.equal(await state.abandonExpired('owner',20,100),2);
    assert.equal(await state.getIntent(a.job.id,0),null); assert.equal(await state.getIntent(b.job.id,0),null);
    assert.equal(await state.claim(a.job.id,'new',21,10),null);
    await assert.rejects(state.abandonExpired('owner',21,101),/invalid cleanup/);
  } finally {sqlite.close();}
});

test('migration rejects a pre-intent running job', () => {
  const sqlite=new DatabaseSync(':memory:');
  try {
    sqlite.exec('CREATE TABLE runs(run_id TEXT PRIMARY KEY)'); seedAccess(sqlite);
    sqlite.exec(readFileSync(new URL('../../workers/core/migrations/0008_export_jobs.sql',import.meta.url),'utf8'));
    sqlite.exec("INSERT INTO export_jobs(id,principal,request_id,request_json,status) VALUES ('old','owner','old','{}','running')");
    assert.throws(()=>sqlite.exec(readFileSync(new URL('../../workers/core/migrations/0009_export_page_intents.sql',import.meta.url),'utf8')),/CHECK constraint failed/);
  } finally {sqlite.close();}
});

test('abandonment invalidates delayed operations carrying a pre-expiry time', async () => {
  const sqlite=new DatabaseSync(':memory:');
  try {
    sqlite.exec('CREATE TABLE runs(run_id TEXT PRIMARY KEY)'); seedAccess(sqlite);
    for (const migration of ['0008_export_jobs.sql','0009_export_page_intents.sql','0012_export_retention.sql']) sqlite.exec(readFileSync(new URL(`../../workers/core/migrations/${migration}`,import.meta.url),'utf8'));
    const state=exportState(adapter(sqlite));
    const job=await state.admit({principal:'owner',requestId:'delayed',bounds:{experimentIds:['one']},fields:['id'],maxPages:1});
    const claim=await state.claim(job.id,'worker',10,10);
    await state.putIntent(job.id,0,JSON.stringify({fence:claim.fence}),'worker',claim.fence,11);
    sqlite.prepare('INSERT INTO export_retention VALUES (?,20)').run(job.id);
    assert.equal(await state.abandonExpired('owner',20,1),1);
    await assert.rejects(state.assertClaim(job.id,'worker',claim.fence,11),/claim lost/);
    await assert.rejects(state.putIntent(job.id,0,'{}','worker',claim.fence,11),/claim lost/);
    await assert.rejects(state.commitChunk(job.id,0,{fence:claim.fence,key:`${job.id}/attempts/${claim.fence}/chunks/0`},'worker',claim.fence,11),/intent missing|claim lost/);
    await assert.rejects(state.markReady(job.id,{key:'manifest'},'worker',claim.fence,11),/claim lost/);
    assert.equal(await state.getIntent(job.id,0),null);
  } finally {sqlite.close();}
});

test('concurrent page reader adopts receipt committed before its intent write', async () => {
  const sqlite=new DatabaseSync(':memory:');
  try {
    sqlite.exec('CREATE TABLE runs(run_id TEXT PRIMARY KEY)'); seedAccess(sqlite);
    for (const migration of ['0008_export_jobs.sql','0009_export_page_intents.sql','0012_export_retention.sql']) sqlite.exec(readFileSync(new URL(`../../workers/core/migrations/${migration}`,import.meta.url),'utf8'));
    const state=exportState(adapter(sqlite));
    const job=await state.admit({principal:'owner',requestId:'concurrent',bounds:{experimentIds:['one']},fields:['id'],maxPages:1});
    const claim=await state.claim(job.id,'worker',10,10), records=new Map();
    const objects={async get(k){return records.get(k)??null;},async putIfAbsent(k,v){if(records.has(k))return false;records.set(k,v.slice());return true;}};
    let release, entered; const hold=new Promise(resolve=>{release=resolve;}), waiting=new Promise(resolve=>{entered=resolve;});
    const slowReader={async authorize(){},async page(){entered();await hold;return {rows:[{id:'later'}],next:null};}};
    const fastReader={async authorize(){},async page(){return {rows:[{id:'first'}],next:null};}};
    const args={state,objects,claim:{owner:'worker',fence:claim.fence},clock:()=>11};
    const slow=runExport(job.id,{...args,reader:slowReader});
    await waiting;
    await assert.rejects(runExport(job.id,{...args,reader:fastReader},{afterChunk(){throw Error('pause after receipt');}}),/pause after receipt/);
    release();
    await slow;
    assert.equal(await state.getIntent(job.id,0),null);
    const chunks=await downloadExport(job.id,'owner',{state,reader:fastReader,objects});
    assert.deepEqual(JSON.parse(new TextDecoder().decode(chunks[0])),[{id:'first'}]);
  } finally {sqlite.close();}
});

test('same-fence commit retries when another execution clears the intent', async () => {
  const sqlite=new DatabaseSync(':memory:');
  try {
    sqlite.exec('CREATE TABLE runs(run_id TEXT PRIMARY KEY)'); seedAccess(sqlite);
    for (const migration of ['0008_export_jobs.sql','0009_export_page_intents.sql','0012_export_retention.sql']) sqlite.exec(readFileSync(new URL(`../../workers/core/migrations/${migration}`,import.meta.url),'utf8'));
    const state=exportState(adapter(sqlite));
    const job=await state.admit({principal:'owner',requestId:'commit-race',bounds:{experimentIds:['one']},fields:['id'],maxPages:1});
    const claim=await state.claim(job.id,'worker',10,10);
    await state.putIntent(job.id,0,JSON.stringify({fence:claim.fence}),'worker',claim.fence,11);
    const receipt={fence:claim.fence,key:`${job.id}/attempts/${claim.fence}/chunks/0`};
    let entered, release; const waiting=new Promise(resolve=>{entered=resolve;}), hold=new Promise(resolve=>{release=resolve;});
    const original=state.getIntent.bind(state); let first=true;
    state.getIntent=async (...args)=>{if(first){first=false;entered();await hold;}return original(...args);};
    const slow=state.commitChunk(job.id,0,receipt,'worker',claim.fence,11);
    await waiting;
    await state.commitChunk(job.id,0,receipt,'worker',claim.fence,11);
    release(); await slow;
    assert.equal(await state.getIntent(job.id,0),null);
    assert.deepEqual(await state.getChunk(job.id,0),receipt);
  } finally {sqlite.close();}
});
