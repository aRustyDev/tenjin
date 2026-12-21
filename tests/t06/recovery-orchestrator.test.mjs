import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileExport,controlExport} from '../../workers/export/recovery-orchestrator.mjs';

test('pending start reconciles ambiguous creation with a stable id and version', async () => {
  const calls=[];
  const workflows={async create(value){calls.push(value);throw Error('ambiguous');},async get(id){return {async status(){calls.push(id);return {status:'running'};}};}};
  const args={id:'job',state:{async get(){return {status:'pending'};}},controls:{async get(){return {desired:'running',version:2};}},workflows,now:10};
  assert.equal(await reconcileExport(args),'initial');
  assert.deepEqual(calls,[{id:'job',params:{jobId:'job',expected:{owner:null,fence:0,version:2}}},'job']);
});

test('replacement requires an expired known holder and is idempotent across duplicate ticks', async () => {
  const created=[];
  const workflows={async create(value){created.push(value);if(created.length>1) throw Error('duplicate');},async get(){return {async status(){return {status:'running'};}};}};
  let job={status:'running',claimOwner:'job',fence:1,claimExpires:11};
  const args={id:'job',state:{async get(){return job;}},controls:{async get(){return {desired:'running',version:0};}},workflows,now:10};
  assert.equal(await reconcileExport(args),'ineligible');
  job={...job,claimExpires:10};
  await Promise.all([reconcileExport(args),reconcileExport(args)]);
  assert.deepEqual(created[0],created[1]);
  assert.equal(created[0].id,'job-recovery-1');
  job={...job,claimOwner:'unexpected'};
  assert.equal(await reconcileExport(args),'unknown-holder');
});

test('operator control requires a scoped atomic CAS and never pauses a runtime holder', async () => {
  let control={desired:'running',version:0};
  const controls={async setAuthorized(id,version,desired,digest,now){
    assert.equal(now,10);
    if (digest!=='authorized' || version!==control.version || desired===control.desired) return false;
    control={desired,version:version+1};return true;
  }};
  const req=(desired,version)=>new Request(`https://local/?desired=${desired}`,{method:'PATCH',headers:{'if-match':`"${version}"`}});
  const args={id:'job',controls,now:10};
  assert.equal((await controlExport({...args,request:req('paused',0),digest:null})).status,404);
  assert.equal((await controlExport({...args,request:req('paused',0),digest:'revoked'})).status,409);
  assert.equal((await controlExport({...args,request:req('paused',0),digest:'authorized'})).status,200);
  assert.equal((await controlExport({...args,request:req('running',0),digest:'authorized'})).status,409);
  assert.equal((await controlExport({...args,request:req('running',1),digest:'authorized'})).status,200);
  assert.deepEqual(control,{desired:'running',version:2});
});
