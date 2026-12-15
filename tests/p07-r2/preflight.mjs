import { ListMultipartUploadsCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';

// The management token is read-only and distinct from the R2 object credential.
export async function preflight(env, { api = cfApi, inventory = r2Inventory } = {}) {
  const { CF_ACCOUNT_ID: account, CF_API_TOKEN: token, R2_BUCKET: bucket,
    R2_ENDPOINT: endpoint, R2_ACCESS_KEY_ID: key, R2_SECRET_ACCESS_KEY: secret } = env;
  if (!/^[a-f0-9]{32}$/.test(account || '') || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket || '')) {
    throw Error('Missing or malformed account or bucket');
  }
  const jurisdiction = env.R2_JURISDICTION || 'default';
  if (!['default', 'eu', 'us', 'fedramp'].includes(jurisdiction)) throw Error('Invalid R2 jurisdiction');
  const expected = `https://${account}${jurisdiction === 'default' ? '' : '.' + jurisdiction}.r2.cloudflarestorage.com`;
  if (endpoint && endpoint !== expected) throw Error('R2 endpoint does not match account and jurisdiction');
  const resource = `com.cloudflare.edge.r2.bucket.${account}_${jurisdiction}_${bucket}`;
  const path = `accounts/${account}/r2/buckets/${encodeURIComponent(bucket)}`;
  const options = { token, jurisdiction };
  const checks = {};
  const check = async (name, fn) => {
    try { await fn(); checks[name] = 'pass'; }
    catch { checks[name] = 'blocked'; }
  };
  // Verify identity before any dependent bucket inspection or inventory request.
  await check('identity', async () => {
    if (!token) throw Error('Missing management credential');
    const meta = await api(path, options);
    if (meta?.name !== bucket) throw Error('Bucket identity mismatch');
  });
  if (checks.identity === 'pass') {
    await Promise.all([
      check('privacy', async () => {
        const [managed, custom] = await Promise.all([
          api(`${path}/domains/managed`, options), api(`${path}/domains/custom`, options),
        ]);
        if (managed?.enabled !== false || !Array.isArray(custom?.domains) || custom.domains.length) throw Error('Public access enabled or unknown');
      }),
      check('lifecycle', async () => {
        const lifecycle = await api(`${path}/lifecycle`, options);
        if (!Array.isArray(lifecycle?.rules) || !lifecycle.rules.some(r => r.enabled && !r.conditions?.prefix && r.abortMultipartUploadsTransition)) throw Error('Missing lifecycle');
      }),
      check('locks', async () => {
        const lock = await api(`${path}/lock`, options);
        if (!Array.isArray(lock?.rules) || lock.rules.length) throw Error('Locks enabled or unknown');
      }),
      check('notifications', async () => {
        let notification;
        try {
          notification = await api(`accounts/${account}/event_notifications/r2/${encodeURIComponent(bucket)}/configuration`, options);
        } catch (error) {
          // The exact Cloudflare response means this verified bucket has no config.
          if (error.status === 404 && error.codes?.length === 1 && error.codes[0] === 11015 &&
              error.messages?.length === 1 && error.messages[0] === `No event notification config found for bucket '${bucket}': no configurations found for bucket.`) return;
          throw error;
        }
        if (!Array.isArray(notification?.queues) || notification.queues.length) throw Error('Notifications exist or unknown');
      }),
      check('inventory', async () => {
        if (!/^[a-f0-9]{32}$/.test(key || '') || !secret || endpoint !== expected) throw Error('Missing inventory credential or endpoint');
        const contents = await inventory(env);
        if (contents?.objects !== 0 || contents?.uploads !== 0) throw Error('Inventory nonempty or unknown');
      }),
    ]);
  } else {
    for (const name of ['privacy', 'lifecycle', 'locks', 'notifications', 'inventory']) checks[name] = 'skipped';
  }
  // Both token families are tried. A denied or ambiguous policy blocks qualification.
  await check('credentialScope', async () => {
    if (!token || !/^[a-f0-9]{32}$/.test(key || '')) throw Error('Missing management credential or token ID');
    let policy;
    for (const candidate of [`accounts/${account}/tokens/${key}`, `user/tokens/${key}`]) {
      try { policy = await api(candidate, { token }); break; } catch { /* try the other family */ }
    }
    if (!policy || policy.status !== 'active' || !Array.isArray(policy.policies) || policy.policies.length !== 1) throw Error('Policy unavailable or ambiguous');
    const [rule] = policy.policies;
    const groups = rule.permission_groups?.map(g => g.name).sort();
    if (rule.effect !== 'allow' || JSON.stringify(Object.keys(rule.resources || {})) !== JSON.stringify([resource]) ||
        rule.resources[resource] !== '*' || !groups?.includes('Workers R2 Storage Bucket Item Write') ||
        groups.some(group => !['Workers R2 Storage Bucket Item Read', 'Workers R2 Storage Bucket Item Write'].includes(group))) throw Error('Policy outside scope');
  });
  if (Object.values(checks).some(status => status !== 'pass')) {
    const error = Error('R2 preflight blocked');
    error.checks = checks;
    throw error;
  }
  return { account, bucket, jurisdiction, empty: true, private: true, scoped: true, checks };
}

async function cfApi(path, { token, jurisdiction }) {
  const headers = { authorization: `Bearer ${token}` };
  if (jurisdiction && jurisdiction !== 'default') headers['cf-r2-jurisdiction'] = jurisdiction;
  const response = await fetch(`https://api.cloudflare.com/client/v4/${path}`, { headers });
  const result = await response.json();
  if (!response.ok || !result.success) {
    const error = Error(`Cloudflare metadata request failed (${response.status})`);
    error.status = response.status;
    error.codes = Array.isArray(result.errors) ? result.errors.map(item => item.code) : [];
    error.messages = Array.isArray(result.errors) ? result.errors.map(item => item.message) : [];
    throw error;
  }
  return result.result;
}

// A one-item listing proves emptiness only when the provider confirms the
// final page. S3 can omit the entry array on an empty response.
export function emptyInventory(objects, uploads) {
  const empty = entries => entries === undefined || (Array.isArray(entries) && entries.length === 0);
  return objects?.IsTruncated === false && objects.KeyCount === 0 &&
    empty(objects.Contents) && empty(objects.CommonPrefixes) && !objects.NextContinuationToken &&
    uploads?.IsTruncated === false && empty(uploads.Uploads) && empty(uploads.CommonPrefixes) &&
    !uploads.NextKeyMarker && !uploads.NextUploadIdMarker;
}

async function r2Inventory(env) {
  const client = new S3Client({ region: 'auto', endpoint: env.R2_ENDPOINT, forcePathStyle: true,
    credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY }, maxAttempts: 1 });
  try {
    const objects = await client.send(new ListObjectsV2Command({ Bucket: env.R2_BUCKET, MaxKeys: 1 }));
    const uploads = await client.send(new ListMultipartUploadsCommand({ Bucket: env.R2_BUCKET, MaxUploads: 1 }));
    if (!emptyInventory(objects, uploads)) throw Error('Bucket inventory is nonempty or incomplete');
    return { objects: 0, uploads: 0 };
  } finally { client.destroy(); }
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file://').href) {
  preflight(process.env).then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(JSON.stringify({ status: 'blocked', reason: error.message, ...(error.checks ? { checks: error.checks } : {}) })); process.exitCode = 1;
  });
}
