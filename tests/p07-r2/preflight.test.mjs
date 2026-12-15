import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preflight } from './preflight.mjs';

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
