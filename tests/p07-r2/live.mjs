import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openSync, writeFileSync, closeSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { DeleteObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import storage from '../../workers/artifacts/r2-storage.mjs';
import { preflight } from './preflight.mjs';

if (process.env.TENJIN_R2_LIVE !== '1') throw new Error('Set TENJIN_R2_LIVE=1 to run the live witness');
await preflight(process.env);

const env = Object.fromEntries(['R2_BUCKET', 'R2_ENDPOINT', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'].map(name => [name, process.env[name]]));
if (Object.values(env).some(value => !value)) throw new Error('Provide the isolated bucket, S3 endpoint, and bucket-scoped R2 credential through environment variables');
const endpoint = new URL(env.R2_ENDPOINT);
if (endpoint.protocol !== 'https:' || !endpoint.hostname.endsWith('.r2.cloudflarestorage.com')) throw new Error('Expected an HTTPS R2 S3 endpoint');
env.R2_URL_TTL_SECONDS = '5';
const uploadId = randomUUID();
const key = `generations/${randomUUID()}`;
const journalPath = process.env.TENJIN_R2_JOURNAL;
if (!journalPath || !isAbsolute(journalPath)) throw new Error('Set TENJIN_R2_JOURNAL to a new absolute path outside the repository');
const journal = openSync(journalPath, 'wx', 0o600);
const record = state => writeFileSync(journal, JSON.stringify({ bucket: env.R2_BUCKET, key, uploadId, ...state }) + '\n');
record({ state: 'creating' });
const client = new S3Client({ region: 'auto', endpoint: env.R2_ENDPOINT, forcePathStyle: true,
  credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY }, maxAttempts: 1 });
const call = async (action, operation) => storage.fetch(new Request('http://storage.internal/' + action, { method: 'POST', body: JSON.stringify(operation) }), env);
let providerUploadId;
let completed = false;
try {
  const create = await call('create', { key, uploadId, writeId: uploadId });
  assert.equal(create.status, 200, 'multipart create failed');
  ({ providerUploadId } = await create.json());
  record({ state: 'uploading', providerUploadId });
  const operation = { key, uploadId, providerUploadId, numParts: 1 };
  const issue = await call('issue', operation);
  assert.equal(issue.status, 200, 'part signing failed');
  const { credentials: [part] } = await issue.json();
  const put = await fetch(part.url, { method: 'PUT', body: 'tenjin isolated fixture' });
  assert.equal(put.status, 200, 'part upload failed');
  record({ state: 'completing', providerUploadId });
  const complete = await call('complete', { ...operation, parts: [{ part_number: 1, etag: put.headers.get('etag') }] });
  assert.equal(complete.status, 200, 'completion is uncertain');
  const inspect = await (await call('inspect', operation)).json();
  assert.equal(inspect.state, 'complete');
  assert.equal(inspect.writeId, uploadId);
  completed = true;
  record({ state: 'completed', providerUploadId });
  const { url } = await (await call('download', operation)).json();
  assert.equal(await (await fetch(url)).text(), 'tenjin isolated fixture');
  await new Promise(resolve => setTimeout(resolve, 6100));
  assert.equal((await fetch(url)).status, 403, 'expired URL still accepted');
  console.log('PASS isolated R2 multipart upload, identity, direct read and expiry');
} finally {
  if (completed) {
    await client.send(new DeleteObjectCommand({ Bucket: env.R2_BUCKET, Key: key }));
    try {
      await client.send(new HeadObjectCommand({ Bucket: env.R2_BUCKET, Key: key }));
      throw new Error('Fixture object still exists');
    } catch (error) {
      if (error.$metadata?.httpStatusCode !== 404) throw error;
    }
    console.log('PASS fixture object deletion verified');
    record({ state: 'deleted', providerUploadId });
  } else if (providerUploadId) {
    // Completion can succeed without a response. Retain the reservation for reconciliation.
    console.error('HOLD uncertain upload. Inspect the protected journal before cleanup.');
  } else {
    console.error('HOLD uncertain creation. Inspect the protected journal before cleanup.');
  }
  closeSync(journal);
}
