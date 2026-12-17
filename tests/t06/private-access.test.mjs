import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {exportAccess} from '../../workers/core/export-access.mjs';
import {exportState} from '../../workers/core/export-state.mjs';
import {privateExportReader} from '../../workers/export/private-access.mjs';
import {runExport,streamExport} from '../../workers/export/local-workflow.mjs';

function adapter(sqlite) {
  return {prepare(sql){return {bind(...args){const stmt=sqlite.prepare(sql);return {
    async first(){return stmt.get(...args)??null;},
    async run(){return {meta:{changes:Number(stmt.run(...args).changes)}};},
    async all(){return {results:stmt.all(...args)};},
  };}};}};
}
function request(token,path,body) {
  return new Request(`https://core.internal${path}`,{method:body?'POST':'GET',headers:{authorization:`Bearer ${token}`,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
}

test('private Core admission and stream recheck each scoped grant and credential',async()=>{
  const sqlite=new DatabaseSync(':memory:');
  try {
    sqlite.exec("CREATE TABLE runs(run_id TEXT PRIMARY KEY,experiment_id TEXT NOT NULL,user_id TEXT NOT NULL,start_time INTEGER NOT NULL,run_name TEXT NOT NULL); INSERT INTO runs VALUES ('run-a','one','private-a',1,'A'),('run-neighbor','three','private-neighbor',2,'B'),('run-delete','two','private-c',3,'C');");
    for(const file of ['workers/core/schema.sql','workers/core/migrations/0008_export_jobs.sql','workers/core/migrations/0009_export_page_intents.sql','workers/core/migrations/0012_export_retention.sql']) sqlite.exec(readFileSync(file,'utf8'));
    const digest=t=>createHash('sha256').update(t).digest('hex');
    const owner='fixture-owner-token-123456', neighbor='fixture-neighbor-token-123';
    sqlite.prepare('INSERT INTO credentials VALUES (?,?,0,?)').run('owner',digest(owner),100);
    sqlite.prepare('INSERT INTO credentials VALUES (?,?,0,?)').run('neighbor',digest(neighbor),100);
    for(const id of ['one','two']) for(const action of ['read','export']) sqlite.prepare('INSERT INTO permissions VALUES (?,?,?)').run('owner',id,action);
    const db=adapter(sqlite), service=exportAccess(db,()=>10), state=exportState(db);
    const body={requestId:'job1',bounds:{experimentIds:['one','two']},fields:['id'],maxPages:2};
    assert.equal((await service.fetch(request(owner,'/internal/export/admit',{...body,bounds:{...body.bounds,upper:999}}))).status,400);
    assert.equal((await service.fetch(request(neighbor,'/internal/export/admit',body))).status,403);
    const admitted=await service.fetch(request(owner,'/internal/export/admit',body));
    assert.equal(admitted.status,200);
    assert.equal(admitted.headers.get('cache-control'),'no-store');
    const job=await admitted.json();
    assert.equal((await (await service.fetch(request(owner,'/internal/export/admit',body))).json()).id,job.id);
    assert.equal((await service.fetch(request(owner,'/internal/export/admit',{...body,fields:['run_name']}))).status,409);
    assert.equal((await service.fetch(request(owner,'/internal/export/admit',{...body,requestId:'invalid',fields:['password']}))).status,400);
    const route=`/internal/export/status/${job.id}`;
    assert.equal((await service.fetch(request(neighbor,route))).status,404);
    assert.equal((await service.fetch(request(owner,route))).status,200);
    const claim=await state.claim(job.id,'worker',10,100);
    const oldRowid=sqlite.prepare("SELECT rowid AS id FROM runs WHERE run_id='run-delete'").get().id;
    sqlite.exec("DELETE FROM runs WHERE run_id='run-delete'; INSERT INTO runs VALUES ('run-late','two','private-c',3,'C')");
    assert.equal(sqlite.prepare("SELECT rowid AS id FROM runs WHERE run_id='run-late'").get().id,oldRowid);
    assert.equal(sqlite.prepare("SELECT sequence FROM export_run_sequences WHERE run_id='run-late'").get().sequence,4);
    assert.equal((await state.get(job.id)).bounds.upper,3);
    const records=new Map();
    const objects={async get(k){return records.get(k)??null;},async putIfAbsent(k,v){if(records.has(k))return false;records.set(k,v.slice());return true;}};
    const reader=privateExportReader(service,`Bearer ${owner}`);
    const injected=await service.fetch(request(owner,`/internal/export/page/${job.id}`,{cursor:null,fields:['user_id'],experimentIds:['three']}));
    assert.deepEqual(await injected.json(),{rows:[{id:'run-a'}],next:null});
    assert.equal((await service.fetch(request(neighbor,`/internal/export/page/${job.id}`,{cursor:null}))).status,404);
    const raceDb={prepare(sql){const statement=db.prepare(sql);return {bind(...args){const bound=statement.bind(...args);if(!sql.startsWith('SELECT seq.sequence')) return bound;return {...bound,async all(){const result=await bound.all();sqlite.prepare("DELETE FROM permissions WHERE credential_id='owner' AND experiment_id='two' AND action='read'").run();return result;}};}};}};
    assert.equal((await exportAccess(raceDb,()=>10).fetch(request(owner,`/internal/export/page/${job.id}`,{cursor:null}))).status,404);
    sqlite.prepare("INSERT INTO permissions VALUES ('owner','two','read')").run();
    await runExport(job.id,{state,reader,objects,claim:{owner:'worker',fence:claim.fence},clock:()=>11});
    await assert.rejects(streamExport(job.id,`Bearer ${neighbor}`,{state,reader,objects}),/denied/);
    const stream=await streamExport(job.id,`Bearer ${owner}`,{state,reader,objects});
    const input=stream.getReader();
    assert.equal(new TextDecoder().decode((await input.read()).value),'[');
    sqlite.prepare("DELETE FROM permissions WHERE credential_id='owner' AND experiment_id='two' AND action='export'").run();
    await assert.rejects(input.read(),/denied/);
    assert.equal((await service.fetch(request(owner,route))).status,404);
    sqlite.prepare("INSERT INTO permissions VALUES ('owner','two','export')").run();
    sqlite.prepare("UPDATE credentials SET expires_at=10 WHERE id='owner'").run();
    assert.equal((await service.fetch(request(owner,route))).status,404);
    sqlite.prepare("UPDATE credentials SET expires_at=100 WHERE id='owner'").run();
    const legacy=await state.admit({principal:'owner',requestId:'legacy',bounds:{upper:2},fields:['id'],maxPages:1});
    assert.equal((await service.fetch(request(owner,`/internal/export/status/${legacy.id}`))).status,404);
    sqlite.prepare("UPDATE credentials SET revoked=1 WHERE id='owner'").run();
    assert.equal((await service.fetch(request(owner,route))).status,404);
    await assert.rejects(streamExport(job.id,`Bearer ${owner}`,{state,reader,objects}),/denied/);
  } finally {sqlite.close();}
});
