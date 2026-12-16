import {test} from 'node:test';
import assert from 'node:assert/strict';
import {devtoolsSession} from './browser-recovered.mjs';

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
