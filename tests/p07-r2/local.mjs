import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
const moduleName = process.env.MINIFLARE_MODULE ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare';
const { Miniflare } = await import(moduleName);
const accessKeyId = 'local-access-key';
const secretAccessKey = 'local-secret-key';
const mf = new Miniflare({
  workers: [{ config: { name: 'r2-fixture', compatibilityDate: '2026-12-06',
    manifest: { mainModule: 'fixture.mjs', modules: { 'fixture.mjs': { type: 'esm', contents: 'export default { fetch() { return new Response("local R2 fixture"); } }' } } },
    env: { BUCKET: { type: 'r2', name: 'tenjin-p07-fixture', dev: { experimentalS3Credentials: { accessKeyId, secretAccessKey } } } },
  } }],
});
let adapter;
try {
  const base = (await mf.ready).toString().replace(/\/$/, '');
  const env = { R2_BUCKET: 'tenjin-p07-fixture', R2_ENDPOINT: base + '/cdn-cgi/local/r2/s3', R2_ACCESS_KEY_ID: accessKeyId, R2_SECRET_ACCESS_KEY: secretAccessKey, R2_URL_TTL_SECONDS: '1' };
  const bundle = process.env.P07_R2_BUNDLE || '/private/tmp/tenjin-p07-r2-bundle/r2-storage.js';
  adapter = new Miniflare({ workers: [{ config: { name: 'r2-adapter', compatibilityDate: '2026-12-06', compatibilityFlags: ['nodejs_compat'], manifest: { mainModule: 'r2-storage.js', modules: { 'r2-storage.js': { type: 'esm', contents: readFileSync(bundle, 'utf8') } } }, env: Object.fromEntries(Object.entries(env).map(([name, value]) => [name, { type: 'text', value }])) } }] });
  const adapterUrl = (await adapter.ready).toString().replace(/\/$/, '');
  const call = async (action, data) => fetch(adapterUrl + '/' + action, { method: 'POST', body: JSON.stringify(data) });
  const key = 'generations/test-123';
  const uploadId = 'receipt-123';
  const created = await call('create', { key, uploadId, writeId: uploadId });
  assert.equal(created.status, 200, 'create multipart');
  const { providerUploadId } = await created.json();
  assert.ok(providerUploadId);
  assert.notEqual(providerUploadId, uploadId);
  const input = { key, uploadId, providerUploadId, numParts: 1 };
  const issued = await call('issue', input);
  assert.equal(issued.status, 200, 'sign part');
  const { credentials: [part] } = await issued.json();
  assert.equal((await fetch(part.url.replace('X-Amz-Signature=', 'X-Amz-Signature=00'), { method: 'PUT', body: 'bad' })).status, 403);
  const uploaded = await fetch(part.url, { method: 'PUT', body: 'R2 fixture payload' });
  assert.equal(uploaded.status, 200, 'direct signed part');
  const etag = uploaded.headers.get('etag');
  assert.ok(etag);
  assert.equal((await (await call('inspect', input)).json()).state, 'unknown');
  const completed = await call('complete', { ...input, parts: [{ part_number: 1, etag }] });
  assert.equal(completed.status, 200, 'complete multipart');
  assert.deepEqual(await (await call('inspect', input)).json(), { state: 'complete', writeId: uploadId, size: 18 });
  assert.equal((await (await call('inspect', { ...input, uploadId: 'other' })).json()).state, 'unknown');
  const download = await call('download', input);
  const { url } = await download.json();
  assert.equal(await (await fetch(url)).text(), 'R2 fixture payload');
  assert.equal((await call('issue', { ...input, key: '../other' })).status, 400);
  const other = { key: 'generations/aborted-123', uploadId: 'receipt-abort', writeId: 'receipt-abort' };
  const aborted = await (await call('create', other)).json();
  assert.equal((await call('abort', { ...other, providerUploadId: aborted.providerUploadId })).status, 200);
  assert.equal((await (await call('inspect', other)).json()).state, 'unknown');
  await new Promise(resolve => setTimeout(resolve, 2100));
  assert.equal((await fetch(url)).status, 403, 'expired signed URL rejected');
  console.log('PASS local R2 S3 create, presign, upload, complete, inspect and download');
} finally { if (adapter) await adapter.dispose(); await mf.dispose(); }
