import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { interruptedPut } from './interrupted-put.mjs';

test('server receives a partial body before the client disconnects', async () => {
  let observed = 0;
  let declared = 0;
  let onAborted;
  const aborted = new Promise(resolve => { onAborted = resolve; });
  const server = createServer((req) => {
    declared = Number(req.headers['content-length']);
    req.on('data', chunk => { observed += chunk.length; });
    req.on('aborted', onAborted);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await interruptedPut('http://127.0.0.1:' + server.address().port + '/part', {}, { delay: 100 });
    await aborted;
    assert.equal(observed, result.bytesFlushed);
    assert.equal(declared, result.declared);
    assert.ok(observed > 0 && observed < declared);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('invalid interruption sizes fail before opening a request', async () => {
  await assert.rejects(interruptedPut('http://127.0.0.1/', {}, { declared: 1, partial: 1 }), /Invalid interruption sizes/);
});
