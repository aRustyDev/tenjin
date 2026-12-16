import test from 'node:test';
import assert from 'node:assert/strict';
import {runExport, downloadExport} from '../../workers/export/local-workflow.mjs';
import {localJobs} from './state-fixture.mjs';

function fixture() {
  const records = new Map();
  const job = {id:'job-1', status:'pending', bounds:{upper:3}, fields:['id'], maxPages:4};
  let allowed = true, readyCount = 0, requests = 0, firstRows = [{id:1},{id:2}];
  const state = {
    async get(id) { return id === job.id ? job : null; },
    async markReady(id, manifest) { assert.equal(id, job.id); if (job.status !== 'ready') {job.status = 'ready'; job.manifest = manifest; readyCount++;} },
  };
  const objects = {
    async get(key) { return records.get(key) ?? null; },
    async put(key, bytes) { if (records.has(key)) throw Error('duplicate key'); records.set(key, bytes.slice()); },
  };
  const reader = {
    async authorize(_job, actor = 'owner') { if (!allowed || actor !== 'owner') throw Error('denied'); },
    async page(j, cursor) { await this.authorize(j); requests++; return cursor === null ? {rows:firstRows,next:2} : {rows:[{id:3}],next:null}; },
  };
  return {state, objects, reader, records, job, revoke() {allowed = false;}, changeFirstPage() {firstRows = [{id:99}];}, readyCount:()=>readyCount, requests:()=>requests};
}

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
  f.records.set('job-1/chunks/0', new TextEncoder().encode('changed'));
  await assert.rejects(runExport('job-1', f), /object verification failed/);
  assert.equal(f.readyCount(), 0);
  await assert.rejects(downloadExport('job-1', 'owner', f), /unavailable/);
});

test('corruption after ready blocks download', async () => {
  const f = fixture();
  await runExport('job-1', f);
  f.records.set('job-1/chunks/0', new TextEncoder().encode('changed'));
  await assert.rejects(downloadExport('job-1', 'owner', f), /object verification failed/);
});

test('corruption at the ready boundary blocks publication', async () => {
  const f = fixture();
  await assert.rejects(runExport('job-1', f, {beforeReady() {
    f.records.set('job-1/chunks/0', new TextEncoder().encode('changed'));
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
