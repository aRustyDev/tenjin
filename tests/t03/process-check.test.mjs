import test from 'node:test';
import assert from 'node:assert/strict';
import {processState,waitForStopped,withChromeCleanup} from './process-check.mjs';

test('process inspection accepts only a proven absent process and propagates errors', () => {
  assert.equal(processState(123,()=>({status:1,stdout:'',stderr:''})),'absent');
  assert.equal(processState(123,()=>({status:0,stdout:' Z ',stderr:''})),'Z');
  assert.throws(()=>processState(123,()=>({error:new Error('ps unavailable')})),/ps unavailable/);
  assert.throws(()=>processState(123,()=>({status:1,stdout:'',stderr:'permission denied'})),/permission denied/);
  assert.throws(()=>processState(123,()=>({status:0,stdout:'',stderr:''})),/empty process state/);
});

test('termination polling waits for absence and fails when a process remains live', async () => {
  let calls=0;
  await waitForStopped(123,{interval:1,timeout:100,readState:()=>++calls<3?'S':'absent'});
  assert.equal(calls,3);
  await assert.rejects(waitForStopped(123,{interval:1,timeout:5,readState:()=> 'S'}),/still running/);
});

test('readiness failure still stops the owned process', async () => {
  let stopped=0;
  await assert.rejects(withChromeCleanup({async stop(){stopped++;}},async()=>{throw new Error('readiness timed out');}),/readiness timed out/);
  assert.equal(stopped,1);
});
