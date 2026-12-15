import { ListMultipartUploadsCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';

// The management token is read-only and distinct from the R2 object credential.
export async function preflight(env, { api = cfApi, inventory = r2Inventory } = {}) {
  const { CF_ACCOUNT_ID: account, CF_API_TOKEN: token, R2_BUCKET: bucket,
    R2_ENDPOINT: endpoint, R2_ACCESS_KEY_ID: key, R2_SECRET_ACCESS_KEY: secret } = env;
  if (!/^[a-f0-9]{32}$/.test(account || '') || !/^[a-f0-9]{32}$/.test(key || '') ||
      !token || !secret || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket || '')) {
    throw Error('Missing or malformed account, bucket, management token, or R2 credential');
  }
  const jurisdiction = env.R2_JURISDICTION || 'default';
  if (!['default', 'eu', 'us', 'fedramp'].includes(jurisdiction)) throw Error('Invalid R2 jurisdiction');
  const expected = `https://${account}${jurisdiction === 'default' ? '' : '.' + jurisdiction}.r2.cloudflarestorage.com`;
  if (endpoint !== expected) throw Error('R2 endpoint does not match account and jurisdiction');
  const resource = `com.cloudflare.edge.r2.bucket.${account}_${jurisdiction}_${bucket}`;
  const path = `accounts/${account}/r2/buckets/${encodeURIComponent(bucket)}`;
  const options = { token, jurisdiction };
  const meta = await api(path, options);
  if (meta.name !== bucket) throw Error('Bucket identity mismatch');
  const managed = await api(`${path}/domains/managed`, options);
  const custom = await api(`${path}/domains/custom`, options);
  if (managed.enabled !== false || !Array.isArray(custom.domains) || custom.domains.length) throw Error('Bucket public access is enabled or unknown');
  const lifecycle = await api(`${path}/lifecycle`, options);
  if (!Array.isArray(lifecycle.rules) || !lifecycle.rules.some(r => r.enabled && !r.conditions?.prefix && r.abortMultipartUploadsTransition)) {
    throw Error('No bucket-wide incomplete multipart lifecycle');
  }
  const lock = await api(`${path}/lock`, options);
  if (!Array.isArray(lock.rules) || lock.rules.length) throw Error('Bucket has retention rules or their state is unknown');
  // Both token families are tried; an inaccessible policy cannot establish scope.
  let policy;
  for (const candidate of [`accounts/${account}/tokens/${key}`, `user/tokens/${key}`]) {
    try { policy = await api(candidate, { token }); break; } catch { /* try the other family */ }
  }
  if (!policy || policy.status !== 'active' || !Array.isArray(policy.policies) || policy.policies.length !== 1) throw Error('R2 token policy unavailable or not exclusively scoped');
  const [rule] = policy.policies;
  const groups = rule.permission_groups?.map(g => g.name).sort();
  if (rule.effect !== 'allow' || JSON.stringify(Object.keys(rule.resources || {})) !== JSON.stringify([resource]) ||
      rule.resources[resource] !== '*' || !groups?.includes('Workers R2 Storage Bucket Item Write') ||
      groups.some(group => !['Workers R2 Storage Bucket Item Read', 'Workers R2 Storage Bucket Item Write'].includes(group))) {
    throw Error('R2 token does not have exactly bucket-scoped object read/write');
  }
  const notification = await api(`accounts/${account}/event_notifications/r2/${encodeURIComponent(bucket)}/configuration`, options);
  if (!Array.isArray(notification.queues) || notification.queues.length) throw Error('R2 notifications exist or cannot be verified');
  const contents = await inventory(env);
  if (contents.objects || contents.uploads) throw Error('Fixture bucket is not empty');
  return { account, bucket, jurisdiction, empty: true, private: true, scoped: true };
}

async function cfApi(path, { token, jurisdiction }) {
  const headers = { authorization: `Bearer ${token}` };
  if (jurisdiction && jurisdiction !== 'default') headers['cf-r2-jurisdiction'] = jurisdiction;
  const response = await fetch(`https://api.cloudflare.com/client/v4/${path}`, { headers });
  const result = await response.json();
  if (!response.ok || !result.success) throw Error(`Cloudflare metadata request failed (${response.status})`);
  return result.result;
}

async function r2Inventory(env) {
  const client = new S3Client({ region: 'auto', endpoint: env.R2_ENDPOINT, forcePathStyle: true,
    credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY }, maxAttempts: 1 });
  try {
    const objects = await client.send(new ListObjectsV2Command({ Bucket: env.R2_BUCKET, MaxKeys: 1 }));
    const uploads = await client.send(new ListMultipartUploadsCommand({ Bucket: env.R2_BUCKET, MaxUploads: 1 }));
    return { objects: objects.KeyCount || objects.Contents?.length || 0, uploads: uploads.Uploads?.length || 0 };
  } finally { client.destroy(); }
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file://').href) {
  preflight(process.env).then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(`BLOCKED: ${error.message}`); process.exitCode = 1;
  });
}
