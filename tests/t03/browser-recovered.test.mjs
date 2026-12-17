import {test} from 'node:test';
import assert from 'node:assert/strict';
import {devtoolsSession,waitForDevTools} from './browser-recovered.mjs';

for (const event of ['close', 'error']) test(`DevTools ${event} rejects pending and future commands`, async () => {
  const socket = new EventTarget();
  socket.readyState = WebSocket.OPEN;
  socket.send = () => {};
  const {command} = devtoolsSession(socket);
  const first = command('First');
  const second = command('Second');
  socket.dispatchEvent(new Event(event));
  await assert.rejects(first, /connection closed/);
  await assert.rejects(second, /connection closed/);
  await assert.rejects(command('Later'), /connection closed/);
});

test('DevTools discovery waits for a complete local endpoint', async () => {
  const endpoint='/devtools/browser/0f796b14-9682-4fa7-acbd-31764cb131a9';
  let reads=0, waits=0;
  const read=async()=>{
    if(++reads===1) throw Object.assign(new Error('starting'),{code:'ENOENT'});
    if(reads===2) return '4050\n';
    return '4050\n'+(reads===3 ? endpoint.slice(0,-1) : endpoint);
  };
  const address=await waitForDevTools(read,()=>{},()=>{waits++},4);
  assert.deepEqual(address,{port:4050,browserPath:endpoint});
  assert.equal(waits,3);
});

test('DevTools discovery is bounded and preserves process and read failures', async () => {
  for (const bad of ['','65536\n/devtools/browser/abc','8100\n@foreign.test']) {
    await assert.rejects(waitForDevTools(()=>bad,()=>{},()=>{},2),/deadline/);
  }
  await assert.rejects(waitForDevTools(()=>'',()=>{throw Error('exit')},()=>{}),/exit/);
  await assert.rejects(waitForDevTools(()=>{throw Error('permission')},()=>{},()=>{}),/permission/);
});
