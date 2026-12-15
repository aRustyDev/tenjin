import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyInventory, preflight } from './preflight.mjs';

const account = 'a'.repeat(32), key = 'b'.repeat(32), bucket = 'tenjin-test';
const env = { CF_ACCOUNT_ID: account, CF_API_TOKEN: 'metadata', R2_ACCESS_KEY_ID: key,
  R2_SECRET_ACCESS_KEY: 'secret', R2_BUCKET: bucket, R2_ENDPOINT: `https://${account}.r2.cloudflarestorage.com` };
const policy = () => ({ status: 'active', policies: [{ effect: 'allow',
  resources: { [`com.cloudflare.edge.r2.bucket.${account}_default_${bucket}`]: '*' },
  permission_groups: [{ name: 'Workers R2 Storage Bucket Item Write' }] }] });
function fixture({ tokenPolicy = policy(), publicAccess = false, lifecycle = true, queues = [], objects = 0, uploads = 0 } = {}) {
  return {
    api: async path => {
      if (path.includes('/tokens/')) return tokenPolicy;
      if (path.includes('event_notifications')) return { queues };
      if (path.endsWith('/domains/managed')) return { enabled: publicAccess };
      if (path.endsWith('/domains/custom')) return { domains: [] };
      if (path.endsWith('/lifecycle')) return { rules: lifecycle ? [{ enabled: true, abortMultipartUploadsTransition: {} }] : [] };
      if (path.endsWith('/lock')) return { rules: [] };
      return { name: bucket };
    },
    inventory: async () => ({ objects, uploads }),
  };
}
test('accepts a private empty bucket and exactly scoped object credential', async () => {
  assert.equal((await preflight(env, fixture())).scoped, true);
});
test('fails closed on ambiguous scope, public access, missing lifecycle, notifications or nonempty inventory', async () => {
  const wildcard = policy(); wildcard.policies[0].resources = { 'com.cloudflare.edge.r2.bucket.*': '*' };
  const extra = policy(); extra.policies[0].permission_groups.push({ name: 'Account Settings Write' });
  for (const options of [{ tokenPolicy: wildcard }, { tokenPolicy: extra }, { tokenPolicy: null },
    { publicAccess: true }, { lifecycle: false }, { queues: [{}] }, { objects: 1 }, { uploads: 1 }]) {
    await assert.rejects(preflight(env, fixture(options)));
  }
});
test('refuses mismatched account endpoint before any remote request', async () => {
  await assert.rejects(preflight({ ...env, R2_ENDPOINT: 'https://other.r2.cloudflarestorage.com' }, {
    api: async () => { throw Error('unexpected network'); }, inventory: async () => { throw Error('unexpected network'); },
  }), /endpoint does not match/);
});

test('accepts only the exact no-configuration response for the verified bucket', async () => {
  const missing = () => Object.assign(new Error('request failed'), { status: 404, codes: [11015],
    messages: [`No event notification config found for bucket '${bucket}': no configurations found for bucket.`] });
  const normal = fixture();
  const withError = (error, original = normal.api) => ({
    ...normal, api: async (...args) => args[0].includes('event_notifications') ? Promise.reject(error) : original(...args),
  });
  const result = await preflight(env, withError(missing()));
  assert.equal(result.checks.notifications, 'pass');
  for (const error of [
    Object.assign(missing(), { status: 403 }),
    Object.assign(missing(), { codes: [10000] }),
    Object.assign(missing(), { codes: [11015, 999] }),
    Object.assign(missing(), { messages: ['no configurations found for bucket'] }),
    Object.assign(missing(), { messages: [`No event notification config found for bucket 'foreign': no configurations found for bucket.`] }),
    Object.assign(new Error('request failed'), { status: 404 }),
  ]) {
    await assert.rejects(preflight(env, withError(error)), err => err.checks.notifications === 'blocked');
  }
  let inspected = false;
  const foreign = {
    ...normal, api: async path => {
      if (path.includes('event_notifications')) inspected = true;
      if (path.endsWith('/' + bucket)) return { name: 'foreign' };
      return normal.api(path);
    },
    inventory: async () => { throw Error('inventory should be skipped'); },
  };
  await assert.rejects(preflight(env, foreign), err =>
    err.checks.identity === 'blocked' && err.checks.notifications === 'skipped' && err.checks.inventory === 'skipped');
  assert.equal(inspected, false);
});

test('reports independent failures without exposing details and fails closed on unknown inventory', async () => {
  const denied = fixture();
  denied.api = async path => {
    if (path.includes('/tokens/')) throw Error('SECRET-MUST-NEVER-APPEAR');
    return fixture({ lifecycle: false }).api(path);
  };
  denied.inventory = async () => ({ objects: 0 });
  await assert.rejects(preflight(env, denied), err => {
    assert.equal(err.checks.identity, 'pass');
    assert.equal(err.checks.privacy, 'pass');
    assert.equal(err.checks.lifecycle, 'blocked');
    assert.equal(err.checks.inventory, 'blocked');
    assert.equal(err.checks.credentialScope, 'blocked');
    assert.equal(err.checks.notifications, 'pass');
    assert.ok(!JSON.stringify(err.checks).includes('SECRET-MUST-NEVER-APPEAR'));
    return true;
  });
});

test('reports bucket configuration when object credentials are missing', async () => {
  let inventoryCalled = false;
  const inputs = { ...env, R2_ACCESS_KEY_ID: '', R2_SECRET_ACCESS_KEY: '' };
  const local = { ...fixture(), inventory: async () => { inventoryCalled = true; } };
  await assert.rejects(preflight(inputs, local), err => {
    assert.equal(err.checks.identity, 'pass');
    assert.equal(err.checks.privacy, 'pass');
    assert.equal(err.checks.lifecycle, 'pass');
    assert.equal(err.checks.notifications, 'pass');
    assert.equal(err.checks.inventory, 'blocked');
    assert.equal(err.checks.credentialScope, 'blocked');
    return true;
  });
  assert.equal(inventoryCalled, false);
});

test('extracts the no-configuration response from the real Cloudflare HTTP adapter', async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const normal = fixture();
  globalThis.fetch = async url => {
    const path = new URL(url).pathname.replace('/client/v4/', '');
    if (path.includes('event_notifications')) {
      return Response.json({ success: false, errors: [{ code: 11015,
        message: `No event notification config found for bucket '${bucket}': no configurations found for bucket.` }] }, { status: 404 });
    }
    return Response.json({ success: true, result: await normal.api(path) });
  };
  const result = await preflight(env, { inventory: normal.inventory });
  assert.equal(result.checks.notifications, 'pass');
});

test('empty receipts require complete object and multipart pages', () => {
  const objects = { IsTruncated: false, KeyCount: 0 };
  const uploads = { IsTruncated: false };
  assert.equal(emptyInventory(objects, uploads), true);
  assert.equal(emptyInventory({ ...objects, Contents: [] }, { ...uploads, Uploads: [] }), true);
  for (const partial of [null, {}, { KeyCount: 0 }, { IsTruncated: false },
    { ...objects, KeyCount: 1 }, { ...objects, Contents: [{}] }, { ...objects, Contents: null },
    { ...objects, IsTruncated: true }, { ...objects, NextContinuationToken: 'next' },
    { ...objects, CommonPrefixes: [{}] }]) {
    assert.equal(emptyInventory(partial, uploads), false);
  }
  for (const partial of [null, {}, { IsTruncated: true }, { ...uploads, Uploads: [{}] },
    { ...uploads, Uploads: null }, { ...uploads, NextKeyMarker: 'next' },
    { ...uploads, NextUploadIdMarker: 'next' }, { ...uploads, CommonPrefixes: [{}] }]) {
    assert.equal(emptyInventory(objects, partial), false);
  }
});

test('preflight rejects incomplete SDK replies even when the credential and bucket checks pass', async t => {
  const { S3Client, ListObjectsV2Command, ListMultipartUploadsCommand } = await import('@aws-sdk/client-s3');
  const { api } = fixture();
  const objects = { IsTruncated: false, KeyCount: 0 };
  const uploads = { IsTruncated: false };
  let pages = [objects, uploads];
  t.mock.method(S3Client.prototype, 'send', async command => {
    if (command instanceof ListObjectsV2Command) return pages[0];
    assert.ok(command instanceof ListMultipartUploadsCommand);
    return pages[1];
  });
  assert.equal((await preflight(env, { api })).empty, true);
  for (pages of [[{}, uploads], [objects, {}], [objects, { IsTruncated: true }]]) {
    await assert.rejects(preflight(env, { api }), error =>
      error.checks?.inventory === 'blocked' && error.checks?.credentialScope === 'pass');
  }
});
