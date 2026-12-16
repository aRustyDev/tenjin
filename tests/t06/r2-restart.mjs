import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {runExport, downloadExport} from '../../workers/export/local-workflow.mjs';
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
  await db.prepare(await readFile(new URL('../../workers/core/migrations/0008_export_jobs.sql',import.meta.url),'utf8')).run();
  job = await ledger.admit({principal:'owner',requestId:'req',bounds:{upper:2},fields:['id'],maxPages:3});
  const claim = await ledger.claim(job.id,'worker',100,100);
  let state = {get:ledger.get, markReady:(id, manifest) => ledger.markReady(id,manifest,'worker',claim.fence,101)};
  await assert.rejects(runExport(job.id, {state, reader, objects}, {afterChunkPut() { throw Error('lost acknowledgment'); }}), /lost acknowledgment/);
  assert.equal(calls, 1);
  await mf.dispose(); mf = null;
  row = 99;
  ({objects, ledger, db} = await open());
  state = {get:ledger.get, markReady:(id, manifest) => ledger.markReady(id,manifest,'worker',claim.fence,101)};
  await runExport(job.id, {state, reader, objects});
  assert.equal(calls, 2);
  const chunks = await downloadExport(job.id, 'owner', {state, reader, objects});
  assert.deepEqual(JSON.parse(new TextDecoder().decode(chunks[0])), [{id:1}]);
  assert.equal(await objects.putIfAbsent(`${job.id}/chunks/0`, new TextEncoder().encode('overwrite')), false);
  assert.equal((await ledger.get(job.id)).status,'ready');
  console.log('PASS local D1 and R2 persist atomic chunks and job state across runtime restart and reject overwrite');
} finally {
  await mf?.dispose();
  await rm(directory, {recursive:true, force:true});
}
