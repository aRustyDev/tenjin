import test from 'node:test';
import assert from 'node:assert/strict';
import {runExport, downloadExport} from '../../workers/export/local-workflow.mjs';

function fixture() {
  const records = new Map();
  const job = {id:'job-1', status:'pending', bounds:{upper:3}, fields:['id'], maxPages:4};
  let allowed = true, readyCount = 0, requests = 0;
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
    async page(j, cursor) { await this.authorize(j); requests++; return cursor === null ? {rows:[{id:1},{id:2}],next:2} : {rows:[{id:3}],next:null}; },
  };
  return {state, objects, reader, records, job, revoke() {allowed = false;}, readyCount:()=>readyCount, requests:()=>requests};
}

test('interrupted chunk and lost ready write resume same job without exposing partials', async () => {
  const f = fixture();
  await assert.rejects(runExport('job-1', f, {afterChunk() {throw Error('interrupted');}}), /interrupted/);
  await assert.rejects(downloadExport('job-1', 'owner', f), /unavailable/);
  await assert.rejects(runExport('job-1', f, {beforeReady() {throw Error('ready write lost');}}), /ready write lost/);
  await assert.rejects(downloadExport('job-1', 'owner', f), /unavailable/);
  assert.equal((await runExport('job-1', f)).status, 'ready');
  assert.equal((await runExport('job-1', f)).status, 'ready');
  assert.equal(f.readyCount(), 1);
  assert.equal((await downloadExport('job-1', 'owner', f)).length, 2);
  await assert.rejects(downloadExport('job-1', 'other', f), /denied/);
  f.revoke();
  await assert.rejects(downloadExport('job-1', 'owner', f), /denied/);
});

test('tampered chunk prevents publication and completed downloads', async () => {
  const f = fixture();
  await assert.rejects(runExport('job-1', f, {beforeReady() {throw Error('stop');}}), /stop/);
  f.records.set('job-1/chunks/0', new TextEncoder().encode('changed'));
  await assert.rejects(runExport('job-1', f), /immutable object mismatch/);
  assert.equal(f.readyCount(), 0);
  await assert.rejects(downloadExport('job-1', 'owner', f), /unavailable/);
});

test('revocation between pages holds output and prevents ready', async () => {
  const f = fixture();
  await assert.rejects(runExport('job-1', f, {afterChunk() {f.revoke();}}), /denied/);
  assert.equal(f.requests(), 1);
  assert.equal(f.readyCount(), 0);
  await assert.rejects(downloadExport('job-1', 'owner', f), /unavailable/);
});
