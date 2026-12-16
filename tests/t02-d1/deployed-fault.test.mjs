import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../workers/t02-fault/index.mjs';

const model = 't02-fixture-model-' + 'a'.repeat(32);
function setup(status=200) {
  let attempts=0, calls=0;
  return { env:{T02_MODEL:model, DB:{prepare(sql){assert.equal(sql,'UPDATE t02_fault_attempts SET n=n+1'); return {run:async()=>{attempts++;}};}}, CORE:{fetch:async()=>{calls++;return new Response('core',{status});}}}, counts:()=>[attempts,calls] };
}
function request(body, path='/api/2.0/mlflow/model-versions/create') {return new Request('https://private'+path,{method:'POST',body:JSON.stringify(body)});}
test('loses only the selected committed response',async()=>{
  const h=setup();
  await assert.rejects(worker.fetch(request({name:model,source:'runs:/abc/lost'}),h.env),/injected lost response/);
  assert.deepEqual(h.counts(),[1,1]);
});
test('forwards other models, paths, and malformed bodies',async()=>{
  const h=setup();
  for (const req of [request({name:'other',source:'runs:/abc/lost'}),request({name:model,source:'runs:/abc/lost'},'/other'),request({name:model,source:'runs:/abc/not-lost'}),new Request('https://private/api/2.0/mlflow/model-versions/create',{method:'POST',body:'bad'})]) assert.equal((await worker.fetch(req,h.env)).status,200);
  assert.deepEqual(h.counts(),[0,4]);
});
test('preserves Core failures and refuses missing configuration',async()=>{
  const h=setup(400);
  assert.equal((await worker.fetch(request({name:model,source:'runs:/abc/lost'}),h.env)).status,400);
  assert.deepEqual(h.counts(),[1,1]);
  h.env.T02_MODEL='';
  assert.equal((await worker.fetch(request({}),h.env)).status,503);
  assert.deepEqual(h.counts(),[1,1]);
});
