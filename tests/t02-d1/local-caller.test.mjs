import {test} from 'node:test';
import assert from 'node:assert/strict';
import caller from '../../workers/t02-caller/index.mjs';
import gateway from '../../workers/gateway/index.mjs';

test('caller only forwards loopback MLflow requests through its binding', async () => {
  const seen = [];
  const env = {GATEWAY: {fetch: async request => {
    seen.push([new URL(request.url).pathname, request.headers.get('authorization')]);
    return new Response('ok');
  }}};
  const allowed = new Request('http://127.0.0.1:8787/api/2.0/mlflow/runs/get',
    {headers:{authorization:'Bearer synthetic'}});
  assert.equal((await caller.fetch(allowed, env)).status, 200);
  for (const url of ['https://example.invalid/api/2.0/mlflow/runs/get', 'http://127.0.0.1:8787/internal']) {
    assert.equal((await caller.fetch(new Request(url), env)).status, 404);
  }
  assert.equal((await caller.fetch(allowed, {})).status, 404);
  assert.deepEqual(seen, [['/api/2.0/mlflow/runs/get', 'Bearer synthetic']]);
});

test('caller preserves Gateway authentication and does not trust identity headers', async () => {
  let calls = 0;
  const token = 'synthetic-fixture-token-123456789';
  const core = {fetch: async request => {
    calls++;
    assert.equal(request.headers.get('authorization'), `Bearer ${token}`);
    assert.equal(request.headers.get('x-user-id'), null);
    return new Response('synthetic core');
  }};
  const env = {GATEWAY: {fetch: request => gateway.fetch(request, {CORE: core})}};
  const url = 'http://127.0.0.1:8787/api/2.0/mlflow/experiments/create';
  const request = headers => new Request(url, {method: 'POST', headers});
  assert.equal((await caller.fetch(request({authorization:`Bearer ${token}`, 'x-user-id':'forged'}), env)).status, 200);
  assert.equal((await caller.fetch(request({authorization:'Bearer short'}), env)).status, 401);
  assert.equal(calls, 1);
});
