import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {runExport, downloadExport, streamExport} from '../../workers/export/local-workflow.mjs';
import {r2Objects} from '../../workers/export/r2-objects.mjs';
import {exportState} from '../../workers/core/export-state.mjs';

if (!process.env.MINIFLARE_MODULE) throw Error('MINIFLARE_MODULE is required');
if (process.env.TENJIN_R2_LIVE !== '0') throw Error('TENJIN_R2_LIVE must be 0');
const {Miniflare} = await import(pathToFileURL(process.env.MINIFLARE_MODULE).href);
const directory = await mkdtemp(join(tmpdir(), 'tenjin-export-r2-'));
let mf;
let job;
let calls = 0, row = 1;
const reader = {
  async authorize(_job, actor = 'owner') { if (actor !== 'owner') throw Error('denied'); },
  async page(_job, cursor) { calls++; return cursor === null ? {rows:[{id:row}], next:1} : {rows:[{id:2}], next:null}; },
};
const open = async () => {
  mf = new Miniflare({resourcePersistencePath:directory, workers:[{config:{name:'export-fixture', compatibilityDate:'2026-12-06', manifest:{mainModule:'fixture.mjs', modules:{'fixture.mjs':{type:'esm', contents:'export default {fetch(){return new Response("ok")}}'}}}, env:{EXPORTS:{type:'r2',name:'t06-export-fixture'}, DB:{type:'d1',id:'t06-export-db'}}}}]});
  const db = await mf.getD1Database('DB', 'export-fixture');
  return {objects:r2Objects(await mf.getR2Bucket('EXPORTS', 'export-fixture')), ledger:exportState(db), db};
};
try {
  let {objects, ledger, db} = await open();
  await db.prepare('CREATE TABLE runs(run_id TEXT PRIMARY KEY)').run();
  const base=await readFile(new URL('../../workers/core/schema.sql',import.meta.url),'utf8');
  await db.batch(base.match(/\s*(?:CREATE TRIGGER\b[\s\S]*?\bEND|[^;]+);/g).map(s=>db.prepare(s)));
  await db.prepare("INSERT INTO credentials VALUES ('owner','fixture',0,9999999999)").run();
  await db.prepare("INSERT INTO permissions VALUES ('owner','one','read'),('owner','one','export')").run();
  const schema=await readFile(new URL('../../workers/core/migrations/0008_export_jobs.sql',import.meta.url),'utf8');
  await db.batch(schema.match(/\s*(?:CREATE TRIGGER\b[\s\S]*?\bEND|[^;]+);/g).map(s=>db.prepare(s)));
  await db.prepare(await readFile('workers/core/migrations/0009_export_page_intents.sql','utf8')).run();
  await db.batch((await readFile('workers/core/migrations/0012_export_retention.sql','utf8')).replace(/^--.*$/gm,'').split(';').filter(s=>s.trim()).map(s=>db.prepare(s)));
  job = await ledger.admit({principal:'owner',requestId:'req',bounds:{upper:2,experimentIds:['one']},fields:['id'],maxPages:3});
  const acquired = await ledger.claim(job.id,'worker',100,100);
  const claim = {owner:'worker', fence:acquired.fence};
  const clock = () => 101;
  let state = ledger;
  await assert.rejects(runExport(job.id, {state, reader, objects, claim, clock}, {afterChunkPut() { throw Error('lost acknowledgment'); }}), /lost acknowledgment/);
  assert.equal(calls, 1);
  await mf.dispose(); mf = null;
  row = 99;
  ({objects, ledger, db} = await open());
  state = ledger;
  await runExport(job.id, {state, reader, objects, claim, clock});
  assert.equal(calls, 2);
  const chunks = await downloadExport(job.id, 'owner', {state, reader, objects});
  assert.deepEqual(JSON.parse(new TextDecoder().decode(chunks[0])), [{id:1}]);
  assert.equal(await objects.putIfAbsent(`${job.id}/attempts/${claim.fence}/chunks/0`, new TextEncoder().encode('overwrite')), false);
  assert.equal((await ledger.get(job.id)).status,'ready');
  const nextJob=await ledger.admit({principal:'owner',requestId:'two',bounds:{upper:2,experimentIds:['one']},fields:['id'],maxPages:3});
  const old=await ledger.claim(nextJob.id,'old',200,5);
  row=7; calls=0;
  await assert.rejects(runExport(nextJob.id,{state:ledger,reader,objects,claim:{owner:'old',fence:old.fence},clock:()=>201},{afterChunk(){throw Error('interrupted');}}),/interrupted/);
  assert.equal(calls,1);
  await mf.dispose(); mf=null;
  row=99;
  ({objects,ledger,db}=await open());
  const current=await ledger.claim(nextJob.id,'new',205,10);
  await runExport(nextJob.id,{state:ledger,reader,objects,claim:{owner:'new',fence:current.fence},clock:()=>206});
  assert.equal(calls,2);
  const restored=await downloadExport(nextJob.id,'owner',{state:ledger,reader,objects});
  assert.deepEqual(JSON.parse(new TextDecoder().decode(restored[0])),[{id:7}]);
  assert.deepEqual(await new Response(await streamExport(nextJob.id,'owner',{state:ledger,reader,objects})).json(),[{id:7},{id:2}]);
  await assert.rejects(streamExport(nextJob.id,'other',{state:ledger,reader,objects}),/denied/);
  assert.equal((await ledger.getChunk(nextJob.id,0)).fence,old.fence);
  console.log('PASS local D1 and R2 persist atomic chunks and job state across runtime restart and reject overwrite');
} finally {
  await mf?.dispose();
  await rm(directory, {recursive:true, force:true});
}
