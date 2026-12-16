import test from 'node:test';
import assert from 'node:assert/strict';
import {runExport, downloadExport, streamExport, MAX_OBJECT_BYTES} from '../../workers/export/local-workflow.mjs';
import {localJobs} from './state-fixture.mjs';
import {r2Objects} from '../../workers/export/r2-objects.mjs';

function fixture() {
  const records = new Map();
  const job = {id:'job-1', status:'pending', bounds:{upper:3}, fields:['id'], maxPages:4};
  let allowed = true, readyCount = 0, requests = 0, firstRows = [{id:1},{id:2}];
  const receipts = new Map(), intents = new Map();
  const state = {
    async get(id) { return id === job.id ? job : null; },
    async assertClaim(_id, owner, fence) { if (owner !== 'worker' || fence !== 1) throw Error('claim lost'); },
    async getIntent(_id, ordinal) { return intents.get(ordinal) ?? null; },
    async putIntent(_id, ordinal, item) { if (!intents.has(ordinal)) intents.set(ordinal,item); return intents.get(ordinal); },
    async getChunk(_id, ordinal) { return receipts.get(ordinal) ?? null; },
    async commitChunk(_id, ordinal, item) { const old=receipts.get(ordinal); if (old && JSON.stringify(old)!==JSON.stringify(item)) throw Error('chunk receipt conflict'); receipts.set(ordinal,item); },
    async markReady(id, manifest) { assert.equal(id, job.id); if (job.status !== 'ready') {job.status = 'ready'; job.manifest = manifest; readyCount++;} },
  };
  const objects = {
    async get(key) { return records.get(key) ?? null; },
    async putIfAbsent(key, bytes) { if (records.has(key)) return false; records.set(key, bytes.slice()); return true; },
  };
  const reader = {
    async authorize(_job, actor = 'owner') { if (!allowed || actor !== 'owner') throw Error('denied'); },
    async page(j, cursor) { await this.authorize(j); requests++; return cursor === null ? {rows:firstRows,next:2} : {rows:[{id:3}],next:null}; },
  };
  return {state, objects, reader, records, job, claim:{owner:'worker',fence:1}, clock:()=>1, revoke() {allowed = false;}, changeFirstPage() {firstRows = [{id:99}];}, readyCount:()=>readyCount, requests:()=>requests};
}

test('lost chunk acknowledgment reuses the committed page after source changes', async () => {
  const f = fixture();
  await assert.rejects(runExport('job-1', f, {afterChunkPut() {throw Error('ack lost');}}), /ack lost/);
  assert.equal(f.requests(), 1);
  f.changeFirstPage();
  await assert.rejects(downloadExport('job-1', 'owner', f), /unavailable/);
  await runExport('job-1', f);
  assert.equal(f.requests(), 2);
  assert.deepEqual(JSON.parse(new TextDecoder().decode((await downloadExport('job-1', 'owner', f))[0])), [{id:1},{id:2}]);
});

test('cached page checkpoint is reauthorized and verified before resume', async () => {
  const f=fixture(), checkpoints=new Map();
  let executions=0;
  const pageStep=async (ordinal,fn)=>{
    if (checkpoints.has(ordinal)) return checkpoints.get(ordinal);
    executions++;
    const item=await fn(); checkpoints.set(ordinal,item); return item;
  };
  await assert.rejects(runExport('job-1',f,{pageStep,afterChunk(ordinal){if (ordinal===0) throw Error('restart');}}),/restart/);
  assert.equal(executions,1);
  assert.equal(JSON.stringify(checkpoints.get(0)).includes('rows'),false);
  f.changeFirstPage();
  await runExport('job-1',f,{pageStep});
  assert.equal(executions,2);
  assert.equal(f.requests(),2);
  assert.deepEqual(JSON.parse(new TextDecoder().decode((await downloadExport('job-1','owner',f))[0])),[{id:1},{id:2}]);
  const g=fixture(), cached=new Map();
  const cachedStep=async(ordinal,fn)=>{if(!cached.has(ordinal))cached.set(ordinal,await fn());return cached.get(ordinal);};
  await assert.rejects(runExport('job-1',g,{pageStep:cachedStep,afterChunk(){throw Error('restart');}}),/restart/);
  g.revoke();
  await assert.rejects(runExport('job-1',g,{pageStep:cachedStep}),/denied/);
});

test('competing writers adopt the first committed chunk', async () => {
  const f = fixture();
  let entrants = 0, release;
  const barrier = new Promise(resolve => {release = resolve;});
  const original = f.reader.page.bind(f.reader);
  f.reader.page = async (job, cursor) => {
    if (cursor !== null) return original(job, cursor);
    const result = await original(job, cursor);
    if (++entrants === 2) release();
    await barrier;
    return result;
  };
  const results = await Promise.all([runExport('job-1', f), runExport('job-1', f)]);
  assert.equal(results[0].status, 'ready');
  assert.equal(results[1].status, 'ready');
  assert.equal(f.readyCount(), 1);
});

test('interrupted chunk and lost ready write resume same job without exposing partials', async () => {
  const f = fixture();
  await assert.rejects(runExport('job-1', f, {afterChunk() {throw Error('interrupted');}}), /interrupted/);
  f.changeFirstPage();
  await assert.rejects(downloadExport('job-1', 'owner', f), /unavailable/);
  await assert.rejects(runExport('job-1', f, {beforeReady() {throw Error('ready write lost');}}), /ready write lost/);
  await assert.rejects(downloadExport('job-1', 'owner', f), /unavailable/);
  assert.equal((await runExport('job-1', f)).status, 'ready');
  assert.equal((await runExport('job-1', f)).status, 'ready');
  assert.equal(f.readyCount(), 1);
  assert.equal((await downloadExport('job-1', 'owner', f)).length, 2);
  assert.deepEqual(JSON.parse(new TextDecoder().decode((await downloadExport('job-1', 'owner', f))[0])), [{id:1},{id:2}]);
  await assert.rejects(downloadExport('job-1', 'other', f), /denied/);
  f.revoke();
  await assert.rejects(downloadExport('job-1', 'owner', f), /denied/);
});

test('tampered chunk prevents publication and completed downloads', async () => {
  const f = fixture();
  await assert.rejects(runExport('job-1', f, {beforeReady() {throw Error('stop');}}), /stop/);
  f.records.set('job-1/attempts/1/chunks/0', new TextEncoder().encode('changed'));
  await assert.rejects(runExport('job-1', f), /object verification failed/);
  assert.equal(f.readyCount(), 0);
  await assert.rejects(downloadExport('job-1', 'owner', f), /unavailable/);
});

test('corruption after ready blocks download', async () => {
  const f = fixture();
  await runExport('job-1', f);
  f.records.set('job-1/attempts/1/chunks/0', new TextEncoder().encode('changed'));
  await assert.rejects(downloadExport('job-1', 'owner', f), /object verification failed/);
});

test('stream returns one complete JSON array and rejects a denied reader', async () => {
  const f = fixture();
  await runExport('job-1', f);
  const stream = await streamExport('job-1', 'owner', f);
  assert.deepEqual(await new Response(stream).json(),[{id:1},{id:2},{id:3}]);
  await assert.rejects(streamExport('job-1','other',f),/denied/);
});

test('stream stops on revocation between chunks and rejects preexisting corruption', async () => {
  const f = fixture();
  await runExport('job-1', f);
  const stream = await streamExport('job-1','owner',f);
  const input = stream.getReader();
  assert.equal(new TextDecoder().decode((await input.read()).value),'[');
  assert.match(new TextDecoder().decode((await input.read()).value),/"id":1/);
  f.revoke();
  await assert.rejects(input.read(),/denied/);
  const g = fixture();
  await runExport('job-1',g);
  g.records.set('job-1/attempts/1/chunks/1',new TextEncoder().encode('changed'));
  await assert.rejects(streamExport('job-1','owner',g),/object verification failed/);
});

test('stream emits no page when access is revoked during an object read', async () => {
  const f = fixture();
  await runExport('job-1', f);
  const stream=await streamExport('job-1','owner',f);
  const input=stream.getReader();
  assert.equal(new TextDecoder().decode((await input.read()).value),'[');
  let release, started;
  const blocked=new Promise(resolve=>{release=resolve;});
  const waiting=new Promise(resolve=>{started=resolve;});
  const original=f.objects.get.bind(f.objects);
  f.objects.get=async key=>{if(key.endsWith('/chunks/0')) {started();await blocked;} return original(key);};
  const next=input.read();
  await waiting;
  f.revoke(); release();
  await assert.rejects(next,/denied/);
});

test('oversized pages are not persisted and oversized existing objects are rejected', async () => {
  const f=fixture();
  f.reader.page=async()=>({rows:[{large:'x'.repeat(MAX_OBJECT_BYTES)}],next:null});
  await assert.rejects(runExport('job-1',f),/export object too large/);
  assert.equal(f.records.size,0);
  assert.equal(f.readyCount(),0);
  f.records.set('job-1/attempts/1/chunks/0',new Uint8Array(MAX_OBJECT_BYTES+1));
  await assert.rejects(runExport('job-1',f),/export object too large/);
});

test('R2 adapter rejects oversized objects before consuming their bodies', async () => {
  let cancelled=false, consumed=false;
  const bucket={async get(){return {size:MAX_OBJECT_BYTES+1,body:{async cancel(){cancelled=true;}},async arrayBuffer(){consumed=true;}};}};
  await assert.rejects(r2Objects(bucket).get('large'),/export object too large/);
  assert.equal(cancelled,true);
  assert.equal(consumed,false);
});

test('corruption at the ready boundary blocks publication', async () => {
  const f = fixture();
  await assert.rejects(runExport('job-1', f, {beforeReady() {
    f.records.set('job-1/attempts/1/chunks/0', new TextEncoder().encode('changed'));
  }}), /object verification failed/);
  assert.equal(f.readyCount(), 0);
});

test('revocation between pages holds output and prevents ready', async () => {
  const f = fixture();
  await assert.rejects(runExport('job-1', f, {afterChunk() {f.revoke();}}), /denied/);
  assert.equal(f.requests(), 1);
  assert.equal(f.readyCount(), 0);
  await assert.rejects(downloadExport('job-1', 'owner', f), /unavailable/);
});

test('duplicate admission resolves the original job and conflicting reuse is denied', () => {
  const state = localJobs();
  const input = {principal:'owner', requestId:'request-1', bounds:{upper:3}, fields:['id'], maxPages:4};
  const first = state.admit(input);
  assert.equal(state.admit({...input}).id, first.id);
  assert.throws(() => state.admit({...input, fields:['other']}), /conflict/);
  assert.notEqual(state.admit({...input, principal:'other'}).id, first.id);
});

test('an interrupted first chunk stays private and cannot be replaced on retry', async t => {
  for (const changed of [false, true]) {
    const f = fixture();
    // Fail after the first durable write, before the writer can record a
    // separate receipt. This works for both raw and self-describing chunks.
    const write = t.mock.method(f.records, 'set', (key, bytes) => {
      Map.prototype.set.call(f.records, key, bytes);
      throw Error('chunk write acknowledgement lost');
    });
    await assert.rejects(runExport('job-1', f), /chunk write acknowledgement lost/);
    write.mock.restore();
    assert.equal(f.records.size, 1);
    const [key, bytes] = f.records.entries().next().value;
    assert.match(key, /\/chunks\/0$/);
    const original = bytes.slice();
    const stored = JSON.parse(new TextDecoder().decode(original));
    const rawPage = Array.isArray(stored);
    const expected = [{id:1}, {id:2}];
    assert.deepEqual(rawPage ? stored : stored.rows, expected);
    assert.equal(f.readyCount(), 0);
    await assert.rejects(downloadExport('job-1', 'owner', f), /unavailable/);

    if (changed) f.changeFirstPage();
    if (changed && rawPage) {
      // A raw page with no cursor metadata cannot safely resume after drift.
      await assert.rejects(runExport('job-1', f), /immutable object mismatch/);
      assert.equal(f.readyCount(), 0);
      assert.deepEqual([...f.records.keys()], [key]);
      await assert.rejects(downloadExport('job-1', 'owner', f), /unavailable/);
    } else {
      assert.equal((await runExport('job-1', f)).status, 'ready');
      assert.equal(f.readyCount(), 1);
      const parts = await downloadExport('job-1', 'owner', f);
      assert.equal(parts.length, 2);
      assert.deepEqual(JSON.parse(new TextDecoder().decode(parts[0])), expected);
      assert.deepEqual(JSON.parse(new TextDecoder().decode(parts[1])), [{id:3}]);
    }
    assert.deepEqual(f.records.get(key), original);
  }
});
