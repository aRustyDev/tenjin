import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {exportState} from '../../workers/core/export-state.mjs';

function adapter(sqlite) {
  return {prepare(sql) { return {bind(...args) { const stmt=sqlite.prepare(sql); return {
    async first() { return stmt.get(...args) ?? null; },
    async run() { return {meta:{changes:Number(stmt.run(...args).changes)}}; },
  }; }}; }};
}

test('durable admission deduplicates and stale claims cannot publish', async () => {
  const dir=mkdtempSync(join(tmpdir(),'tenjin-export-db-'));
  let db;
  try {
    db=new DatabaseSync(join(dir,'fixture.sqlite'));
    db.exec(readFileSync(new URL('../../workers/core/migrations/0008_export_jobs.sql',import.meta.url),'utf8'));
    let state=exportState(adapter(db));
    const input={principal:'owner',requestId:'req',bounds:{upper:3},fields:['id'],maxPages:4};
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
    await assert.rejects(state.markReady(job.id,{...manifest,digest:'bad'},'worker2',second.fence,16),/claim lost/);
    assert.equal((await state.get(job.id)).status,'ready');
  } finally {
    db?.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
