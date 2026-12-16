import test from 'node:test';
import assert from 'node:assert/strict';
import r2 from '../../workers/artifacts/r2-storage.mjs';

test('R2 download signature requests an attachment', async () => {
  const response = await r2.fetch(new Request('http://storage/download', {
    method: 'POST', body: JSON.stringify({key:'generations/synthetic'})
  }), { R2_BUCKET:'fixture', R2_ENDPOINT:'https://example.invalid',
    R2_ACCESS_KEY_ID:'synthetic', R2_SECRET_ACCESS_KEY:'synthetic' });
  assert.equal(response.status,200);
  const url = new URL((await response.json()).url);
  assert.equal(url.searchParams.get('response-content-disposition'),'attachment');
});
