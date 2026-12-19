// Exercise the real Gateway with a controlled Core boundary. No external I/O.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import gateway from '../../workers/gateway/index.mjs';

// Keep bounded invocation telemetry separate from the machine-readable JSON output.
console.info = (...args) => console.error(...args);

const rows = JSON.parse(execFileSync(process.env.PYTHON || 'python3',
  ['-B', 'scripts/t01/matrix.py'], {encoding:'utf8'}));
const results = [];
const bearer = 'Bearer ' + crypto.randomUUID();
for (const {method, path, retry} of rows) {
  const url = 'http://localhost' + path.replace(/\{[^}]+\}/g,'fixture') + '?probe=synthetic';
  const body = method === 'GET' ? undefined : '{"probe":true}';
  const calls = [];
  let lost = false;
  async function send(authorization) {
    const headers = {'content-type':'application/json',authorization,
      'x-forwarded-user':'spoof','x-actor-id':'spoof',cookie:'spoof=1'};
    return gateway.fetch(new Request(url,{method,headers,body}),{CORE:{async fetch(request) {
      calls.push({url:request.url,method:request.method,body:await request.text(),
        names:[...request.headers.keys()],matches:request.headers.get('authorization')===bearer});
      if (lost) throw Error('synthetic Core interruption');
      return Response.json({ok:true});
    }}});
  }
  const malformed = await send('Bearer short');
  assert.equal(calls.length,0,path);
  const first = await send(bearer);
  if (first.status === 404) {
    assert.equal(malformed.status,404,path);
    assert.equal((await first.json()).error_code,'ENDPOINT_NOT_FOUND');
    assert.equal(calls.length,0,path);
  } else {
    assert.equal(malformed.status,401,path);
    assert.equal(first.status,200,path);
    assert.deepEqual(await first.json(),{ok:true});
    assert.equal(calls.length,1,path);
    lost = true;
    const failure = await send(bearer);
    assert.equal(failure.status,503,path);
    assert.equal((await failure.json()).error_code,'TEMPORARILY_UNAVAILABLE');
    assert.equal(calls.length,2,path);
    lost = false;
    assert.equal((await send(bearer)).status,200,path);
    assert.equal(calls.length,3,path);
    for (const call of calls) assert.deepEqual(call,{url,method,body:body ?? '',
      names:['authorization','content-type'],matches:true},path);
  }
  results.push({method,path,retry,forwarded:!!calls.length});
}
assert.equal(new Set(results.map(r => r.method+' '+r.path)).size,66);
assert.equal(results.filter(r => r.forwarded).length,28);
if (process.argv.length > 2) {
  assert.equal(process.argv.length,3,'Supply one Gateway matrix JSON file');
  const matrix = JSON.parse(readFileSync(process.argv[2],'utf8'));
  const expected = matrix.map(({method,path,retry,admission}) => {
    assert.ok(['guarded','unsupported'].includes(admission));
    return {method,path,retry,forwarded:admission === 'guarded'};
  });
  assert.deepEqual(results,expected);
}
console.log(JSON.stringify(results));
