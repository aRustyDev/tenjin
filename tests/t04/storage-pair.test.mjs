import test from 'node:test';
import assert from 'node:assert/strict';
import {withStoragePair} from './storage-pair.mjs';

test('a failed second storage acquisition closes the first', async () => {
  let calls=0,closed=0,ran=false;
  const start=async()=>{if(++calls===2) throw new Error('bind failed');return {async close(){closed++;}};};
  await assert.rejects(withStoragePair(()=>{ran=true;},start),/bind failed/);
  assert.equal(closed,1);assert.equal(ran,false);
});
