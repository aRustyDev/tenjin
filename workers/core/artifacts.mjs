import { signGrant } from '../artifacts/grant.mjs';

// PoC lifetime is measured from provider admission, independently of signed
// URL validity and the much shorter completion/abort claim lease.
const uploadLifetimeSeconds = 3600;

const error = (status, code, message) => Response.json({ error_code: code, message }, { status });
const denied = () => error(403, 'PERMISSION_DENIED', 'Permission denied');
const unavailable = () => error(503, 'TEMPORARILY_UNAVAILABLE', 'Artifact service unavailable');
const permission = `EXISTS (SELECT 1 FROM credentials c JOIN permissions p ON p.credential_id = c.id
  WHERE c.digest = ? AND c.revoked = 0 AND c.expires_at > ? AND p.experiment_id = ? AND p.action = ?)`;

function parsePath(value) {
  if (typeof value !== 'string') return null;
  const match = value.match(/^\/?experiments\/([A-Za-z0-9_-]{1,128})\/runs\/([A-Za-z0-9_-]{1,128})\/artifacts(?:\/(.*))?$/);
  if (!match) return null;
  const path = match[3] || '';
  if (path.length > 1024 || path.split('/').some(part => part === '.' || part === '..' || part.includes('\\') || /[\x00-\x1f]/.test(part))) return null;
  return { experiment: match[1], run: match[2], path };
}

export async function readJson(request) {
  if (!request.body) throw Error('Missing body');
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 65536) { await reader.cancel(); throw Error('Too large'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function invoke(env, identity, action, resource, operation) {
  const now = Math.floor(Date.now() / 1000);
  const modelScope = identity.model
    ? `AND EXISTS (SELECT 1 FROM model_permissions m WHERE m.credential_id=c.id AND m.name=? AND m.action='read')`
    : '';
  const live = await env.DB.prepare(`SELECT c.id, c.expires_at FROM credentials c WHERE c.digest = ? AND c.id = ? AND c.revoked = 0 AND c.expires_at > ? AND
    EXISTS (SELECT 1 FROM runs r WHERE r.run_id = ? AND r.experiment_id = ?) AND
    EXISTS (SELECT 1 FROM permissions p WHERE p.credential_id = c.id AND p.experiment_id = ? AND p.action = ?) ${modelScope}`)
    .bind(identity.digest, identity.id, now, identity.run, identity.experiment, identity.experiment, identity.role,
      ...(identity.model ? [identity.model] : [])).first();
  if (!live) return new Response(null, { status: 403 });
  const operationHash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(JSON.stringify(operation))))).map(byte => byte.toString(16).padStart(2, '0')).join('');
  const grant = await signGrant({ version: 1, issuer: 'tenjin-core', keyId: env.GRANT_KEY_ID,
    audience: 'artifact-transfer', subject: identity.id, org: 'local', action, resource,
    requestId: crypto.randomUUID(), expiry: Math.min(now + 30, live.expires_at), operationHash }, env.GRANT_SIGNING_KEY);
  return env.TRANSFER.fetch(new Request('http://transfer.internal/', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant, action, resource, operation }) }));
}

// Existing generations created before the migration retain the legacy binding.
function profileFor(row) {
  return row.storage_profile ? { profile: row.storage_profile } : {};
}

// Completed purge generations are tombstones for a logical path. Newer
// in-progress uploads leave the last completed generation visible.
const currentGeneration = `NOT EXISTS (SELECT 1 FROM artifact_uploads newer
  WHERE newer.experiment_id=artifact_uploads.experiment_id AND newer.run_id=artifact_uploads.run_id
    AND newer.path=artifact_uploads.path AND newer.rowid>artifact_uploads.rowid
    AND newer.state IN ('available','purge-claimed','purged'))`;

function listing(rows, path) {
  const prefix = path ? path.replace(/\/$/, '') + '/' : '';
  const files = new Map();
  for (const row of rows) {
    if (!row.path.startsWith(prefix)) continue;
    const remaining = row.path.slice(prefix.length);
    if (!remaining) continue;
    const [name, ...rest] = remaining.split('/');
    files.set(name, rest.length ? { path: name, is_dir: true } : { path: name, is_dir: false, file_size: row.size });
  }
  return Response.json({ files: [...files.values()] });
}

async function pinnedArtifact(env, digest, action, decoded) {
  const match = /^\/?registry\/([A-Za-z0-9_-][A-Za-z0-9_.-]{0,127})\/([1-9]\d*)(?:\/(.*))?$/.exec(decoded);
  if (!match || !Number.isSafeInteger(Number(match[2])) || !['list', 'download'].includes(action)) {
    return error(400, 'INVALID_PARAMETER_VALUE', 'Expected a read-only version path');
  }
  const [, model, version, path = ''] = match;
  if (path.length > 1024 || path.split('/').some(p => p === '..' || p === '.' || /[\\\x00-\x1f]/.test(p))) {
    return error(400, 'INVALID_PARAMETER_VALUE', 'Invalid path');
  }
  const visible = `FROM model_versions v JOIN runs r ON r.run_id=v.run_id
    JOIN credentials c ON c.digest=? AND c.revoked=0 AND c.expires_at>unixepoch()
    JOIN model_permissions m ON m.credential_id=c.id AND m.name=v.name AND m.action='read'
    JOIN permissions p ON p.credential_id=c.id AND p.experiment_id=r.experiment_id AND p.action='read'
    WHERE v.name=? AND v.version=?`;
  const scope = [digest, model, Number(version)];
  const identity = await env.DB.prepare(`SELECT c.id, r.experiment_id AS experiment, r.run_id AS run ${visible}`)
    .bind(...scope).first();
  if (!identity) return denied();
  const files = `FROM model_version_files f JOIN artifact_uploads u ON u.upload_id=f.upload_id
    WHERE f.name=? AND f.version=? AND u.state='available' AND EXISTS (SELECT 1 ${visible})`;
  const args = [model, Number(version), ...scope];
  if (action === 'list') {
    const rows = await env.DB.prepare(`SELECT f.path, u.size ${files} ORDER BY f.path`).bind(...args).all();
    return listing(rows.results, path);
  }
  const row = await env.DB.prepare(`SELECT u.* ${files} AND f.path=?`).bind(...args, path).first();
  if (!row) return error(404, 'RESOURCE_DOES_NOT_EXIST', 'Artifact not found');
  const response = await invoke(env, { ...identity, digest, role: 'read', model }, 'download',
    `registry/${model}/${version}/${path}`, { key: row.object_key, ...profileFor(row) });
  if (response.status === 403) return denied();
  return response.ok ? Response.json(await response.json()) : unavailable();
}

// Tracking lists are relative to the run or logged-model root. These reads
// require current source access and never issue a storage grant.
async function trackingList(env, digest, params, modelId) {
  const invalid = () => error(400, 'INVALID_PARAMETER_VALUE', 'Invalid artifact listing');
  const pathKey = modelId ? 'artifact_directory_path' : 'path';
  const allowed = modelId ? ['model_id', pathKey, 'page_token'] : ['run_id', 'run_uuid', pathKey, 'page_token'];
  if ([...params.keys()].some(k => !allowed.includes(k) || params.getAll(k).length !== 1)) return invalid();
  const id = modelId ?? params.get('run_id') ?? params.get('run_uuid');
  if (!id || !/^[A-Za-z0-9_-]{1,128}$/.test(id) ||
      allowed.some(key => key.endsWith('id') && params.has(key) && params.get(key) !== id)) return invalid();
  const path = params.get(pathKey) ?? '';
  if (path.length > 1024 || (path && path.split('/').some(part =>
    !part || part === '.' || part === '..' || /[\\\x00-\x1f]/.test(part)))) return invalid();
  const secret = env.SEARCH_CURSOR_KEY;
  if (typeof secret !== 'string' || !/^[a-f0-9]{64}$/.test(secret)) return unavailable();
  const bytes = hex => Uint8Array.from(hex.match(/../g), pair => parseInt(pair, 16));
  const key = await crypto.subtle.importKey('raw', bytes(secret), {name:'HMAC',hash:'SHA-256'}, false, ['sign','verify']);
  const signed = name => new TextEncoder().encode(JSON.stringify(['artifact-list-v1',digest,modelId?'model':'run',id,path,name]));
  let after = '';
  if (params.has('page_token')) {
    const token = params.get('page_token');
    if (!/^[a-f0-9]{64}\.[^/\\\x00-\x1f]{1,1024}$/.test(token)) return invalid();
    after = token.slice(65);
    if (!await crypto.subtle.verify('HMAC',key,bytes(token.slice(0,64)),signed(after))) return invalid();
  }

  // Resolve scope, latest visible generations and immediate children in one
  // statement. A purge tombstone must not expose an older generation.
  const pageSize = 100;
  const {results} = await env.DB.prepare(`WITH scoped AS (
    SELECT r.run_id, r.experiment_id, ${modelId ? 'm.directory' : "''"} AS directory
    FROM runs r
    ${modelId ? 'JOIN logged_models m ON m.source_run_id=r.run_id AND m.experiment_id=r.experiment_id' : ''}
    JOIN permissions p ON p.experiment_id=r.experiment_id AND p.action='read'
    JOIN credentials c ON c.id=p.credential_id AND c.revoked=0 AND c.expires_at>unixepoch()
    WHERE c.digest=? AND ${modelId ? 'm.model_id' : 'r.run_id'}=?
  ), target AS (
    SELECT *, (CASE WHEN directory='' THEN '' ELSE directory || '/' END) || ? AS prefix FROM scoped
  ), entries AS (
    SELECT substr(path,length(t.prefix)+1) AS tail, size FROM artifact_uploads
    JOIN target t ON t.run_id=artifact_uploads.run_id AND t.experiment_id=artifact_uploads.experiment_id
    WHERE state='available' AND substr(path,1,length(t.prefix))=t.prefix AND ${currentGeneration}
  ), children AS (
    SELECT CASE WHEN instr(tail,'/')=0 THEN tail ELSE substr(tail,1,instr(tail,'/')-1) END AS name,
      instr(tail,'/')>0 AS is_dir, size FROM entries
  ), page AS (
    SELECT name,max(is_dir) AS is_dir,max(size) AS size FROM children
    WHERE name>? GROUP BY name ORDER BY name LIMIT ?
  )
  SELECT s.*, p.* FROM scoped s LEFT JOIN page p ON 1 ORDER BY p.name`)
    .bind(digest,id,path ? path+'/' : '',after,pageSize+1).all();
  if (!results.length) return error(404,'RESOURCE_DOES_NOT_EXIST','Artifact root not found');
  const {experiment_id,run_id,directory} = results[0];
  const root_uri = `mlflow-artifacts:/experiments/${experiment_id}/runs/${run_id}/artifacts` + (directory ? '/'+directory : '');
  const files = results.slice(0,pageSize).filter(row => row.name !== null).map(row => ({
    path: path ? path+'/'+row.name : row.name, is_dir: !!row.is_dir,
    ...(!row.is_dir && row.size !== null ? {file_size:row.size} : {}),
  }));
  const body = {root_uri,files};
  if (results.length > pageSize) {
    const last = results[pageSize-1].name;
    const mac = await crypto.subtle.sign('HMAC',key,signed(last));
    body.next_page_token = Array.from(new Uint8Array(mac), b=>b.toString(16).padStart(2,'0')).join('')+'.'+last;
  }
  return Response.json(body,{headers:{'cache-control':'private, no-store'}});
}

export async function artifactRequest(request, env, digest) {
  const url = new URL(request.url);
  const route = url.pathname;
  if (request.method === 'GET') {
    const model = route.match(/^\/api\/2\.0\/mlflow\/logged-models\/([A-Za-z0-9_-]{1,128})\/artifacts\/directories$/);
    if (model || route === '/api/2.0/mlflow/artifacts/list') {
      return trackingList(env,digest,url.searchParams,model?.[1]);
    }
  }
  if (request.method === 'GET' && route === '/api/3.0/mlflow/server-info') {
    const identity = await env.DB.prepare('SELECT id FROM credentials WHERE digest = ? AND revoked = 0 AND expires_at > ?')
      .bind(digest, Math.floor(Date.now() / 1000)).first();
    if (!identity) return denied();
    if (!env.TRANSFER || !env.GRANT_SIGNING_KEY) return unavailable();
    return Response.json({ artifacts_presigned_only: true, multipart_uploads_enabled: true, multipart_downloads_enabled: false });
  }
  let action;
  let suffix;
  if (request.method === 'GET' && route === '/api/2.0/mlflow-artifacts/artifacts') {
    action = 'list'; suffix = url.searchParams.get('path');
  } else {
    const match = route.match(/^\/api\/2\.0\/mlflow-artifacts\/(mpu\/create|mpu\/complete|mpu\/abort|presigned)\/(.+)$/);
    if (!match || (match[1] === 'presigned' ? request.method !== 'GET' : request.method !== 'POST')) return null;
    action = { 'mpu/create': 'create', 'mpu/complete': 'complete', 'mpu/abort': 'abort', presigned: 'download' }[match[1]];
    suffix = match[2];
  }
  let decoded;
  try { decoded = decodeURIComponent(suffix); } catch { return error(400, 'INVALID_PARAMETER_VALUE', 'Invalid path'); }
  if (/^\/?registry\//.test(decoded)) return pinnedArtifact(env, digest, action, decoded);
  const target = parsePath(decoded);
  if (!target) return error(400, 'INVALID_PARAMETER_VALUE', 'Invalid path');
  let input = {};
  if (request.method === 'POST') {
    try { input = await readJson(request); } catch { return error(400, 'INVALID_PARAMETER_VALUE', 'Invalid JSON'); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) return error(400, 'INVALID_PARAMETER_VALUE', 'Invalid request');
  }
  if (action === 'create') {
    if (typeof input.path !== 'string' || !input.path || input.path.includes('/') || input.path.includes('\\') || input.path === '.' || input.path === '..' || !Number.isSafeInteger(input.num_parts) || input.num_parts < 1 || input.num_parts > 10000) {
      return error(400, 'INVALID_PARAMETER_VALUE', 'Invalid upload');
    }
    target.path = [target.path, input.path].filter(Boolean).join('/');
  }
  const now = Math.floor(Date.now() / 1000);
  const role = ['list', 'download'].includes(action) ? 'read' : 'upload';
  const identity = await env.DB.prepare(`SELECT c.id FROM credentials c WHERE c.digest = ? AND c.revoked = 0 AND c.expires_at > ? AND
    EXISTS (SELECT 1 FROM runs r WHERE r.run_id = ? AND r.experiment_id = ?) AND
    EXISTS (SELECT 1 FROM permissions p WHERE p.credential_id = c.id AND p.experiment_id = ? AND p.action = ?)`)
    .bind(digest, now, target.run, target.experiment, target.experiment, role).first();
  if (!identity) return denied();
  Object.assign(identity, { digest, run: target.run, experiment: target.experiment, role });
  if (!env.TRANSFER || !env.GRANT_SIGNING_KEY) return unavailable();
  const resource = `${target.experiment}/${target.run}/${target.path}`;
  if (action === 'list') {
    const rows = await env.DB.prepare(`SELECT path, size FROM artifact_uploads WHERE experiment_id = ? AND run_id = ? AND state = 'available' AND ${currentGeneration} AND ${permission} ORDER BY rowid ASC`)
      .bind(target.experiment, target.run, digest, Math.floor(Date.now() / 1000), target.experiment, role).all();
    return listing(rows.results, target.path);
  }
  if (action === 'create') {
    const uploadId = crypto.randomUUID();
    const key = `generations/${crypto.randomUUID()}`;
    // Enable only with the migration and both bindings configured. Classification
    // is derived from Core's authorized catalog, never from client input.
    let profile;
    if (env.PROFILE_ROUTING === '1') {
      const model = await env.DB.prepare(`SELECT model_id FROM logged_models
        WHERE source_run_id=? AND experiment_id=? AND
          (directory=? OR substr(?,1,length(directory)+1)=directory || '/') LIMIT 1`)
        .bind(target.run, target.experiment, target.path, target.path).first();
      profile = model ? 'model-weights' : 'run-artifacts';
    }
    const inserted = await env.DB.prepare(`INSERT INTO artifact_uploads(upload_id, experiment_id, run_id, path, object_key, num_parts, state${profile ? ', storage_profile' : ''})
      SELECT ?, ?, ?, ?, ?, ?, 'reserved'${profile ? ', ?' : ''} WHERE ${permission} AND EXISTS (SELECT 1 FROM runs WHERE run_id = ? AND experiment_id = ?)`)
      .bind(uploadId, target.experiment, target.run, target.path, key, input.num_parts, ...(profile ? [profile] : []),
        digest, now, target.experiment, 'upload', target.run, target.experiment).run();
    if (!inserted.meta.changes) return denied();
    const initialized = await invoke(env, identity, 'create', resource, { uploadId, key, numParts: input.num_parts, writeId: uploadId, ...(profile ? { profile } : {}) });
    if (!initialized.ok) return unavailable();
    const created = await initialized.json();
    if (typeof created.providerUploadId !== 'string' || !created.providerUploadId) return unavailable();
    const admitted = Math.floor(Date.now() / 1000);
    const marked = await env.DB.prepare(`UPDATE artifact_uploads SET state = 'uploading', provider_upload_id = ?, upload_expires_at = ?
      WHERE upload_id = ? AND state = 'reserved' AND ${permission}`)
      .bind(created.providerUploadId, admitted + uploadLifetimeSeconds, uploadId, digest, admitted, target.experiment, 'upload').run();
    if (!marked.meta.changes) return denied();
    const issued = await invoke(env, identity, 'issue', resource, { uploadId, providerUploadId: created.providerUploadId, key, numParts: input.num_parts, ...(profile ? { profile } : {}) });
    if (!issued.ok) return unavailable();
    const result = await issued.json();
    return Response.json({ upload_id: uploadId, credentials: result.credentials });
  }
  if (action === 'download') {
    const row = await env.DB.prepare(`SELECT * FROM artifact_uploads WHERE experiment_id = ? AND run_id = ? AND path = ? AND state = 'available' AND ${currentGeneration} AND ${permission} ORDER BY rowid DESC LIMIT 1`)
      .bind(target.experiment, target.run, target.path, digest, Math.floor(Date.now() / 1000), target.experiment, role).first();
    if (!row) return error(404, 'RESOURCE_DOES_NOT_EXIST', 'Artifact not found');
    const response = await invoke(env, identity, 'download', resource, { key: row.object_key, ...profileFor(row) });
    if (!response.ok) return unavailable();
    // The local byte fixture does not implement ranged GET. An absent size makes
    // the pinned SDK use its direct, non-ranged download path.
    return Response.json(await response.json());
  }
  if (typeof input.path !== 'string' || !input.path || input.path.includes('/') || input.path.includes('\\') || typeof input.upload_id !== 'string') return error(400, 'INVALID_PARAMETER_VALUE', 'Invalid upload');
  const path = [target.path, input.path].filter(Boolean).join('/');
  const row = await env.DB.prepare(`SELECT * FROM artifact_uploads WHERE upload_id = ? AND experiment_id = ? AND run_id = ? AND path = ?`)
    .bind(input.upload_id, target.experiment, target.run, path).first();
  if (!row) return error(404, 'RESOURCE_DOES_NOT_EXIST', 'Upload not found');
  if (action === 'abort' && row.state === 'aborted') return Response.json({});
  let parts;
  if (action === 'complete') {
    if (!Array.isArray(input.parts) || input.parts.length !== row.num_parts || input.parts.some((part, index) => part.part_number !== index + 1 || typeof part.etag !== 'string' || !part.etag)) return error(400, 'INVALID_PARAMETER_VALUE', 'Invalid parts');
    parts = input.parts.map(({ part_number, etag }) => ({ part_number, etag }));
    if (row.state === 'available') return row.parts === JSON.stringify(parts) ? Response.json({}) : error(409, 'INVALID_STATE', 'Conflicting completion');
  }
  return finishUpload(env, identity, row, action, parts);
}

// A stale scan must still win the same conditional claim as an SDK abort.
const eligible = `upload_expires_at <= ? AND provider_upload_id <> ''
  AND parts IS NULL AND claim_expires_at IS NULL`;

async function finishUpload(env, identity, row, action, parts, expiry = false) {
  const state = action === 'complete' ? 'completing' : 'aborting';
  const now = Math.floor(Date.now() / 1000);
  const acquired = await env.DB.prepare(`UPDATE artifact_uploads SET state = ?, parts = ?, claim_fence = claim_fence + 1, claim_expires_at = ?
    WHERE upload_id = ? AND state = 'uploading' AND claim_fence = ? AND provider_upload_id = ? AND object_key = ?
      AND experiment_id = ? AND run_id = ? AND ${permission} ${expiry ? 'AND ' + eligible : ''}`)
    .bind(state, parts ? JSON.stringify(parts) : null, now + 30, row.upload_id, row.claim_fence, row.provider_upload_id, row.object_key,
      identity.experiment, identity.run, identity.digest, now, identity.experiment, 'upload', ...(expiry ? [now] : [])).run();
  if (!acquired.meta.changes) return error(409, 'INVALID_STATE', 'Upload is not available');
  const resource = `${identity.experiment}/${identity.run}/${row.path}`;
  const response = await invoke(env, identity, action, resource, { uploadId: row.upload_id, providerUploadId: row.provider_upload_id, key: row.object_key, ...profileFor(row), ...(parts ? { parts } : {}) });
  if (!response.ok) return unavailable();
  const result = await response.json();
  if (action === 'abort' && (response.status !== 200 || !result || typeof result !== 'object' ||
      Array.isArray(result) || Object.keys(result).length !== 0)) return unavailable();
  if (action === 'complete') {
    const verification = await invoke(env, identity, 'inspect', resource, { uploadId: row.upload_id, providerUploadId: row.provider_upload_id, key: row.object_key, ...profileFor(row) });
    if (!verification.ok) return unavailable();
    const observed = await verification.json();
    if (observed.state !== 'complete' || observed.writeId !== row.upload_id || !Number.isSafeInteger(observed.size) || observed.size < 0 || observed.size !== result.size) return unavailable();
  }
  const settled = Math.floor(Date.now() / 1000);
  const changed = await env.DB.prepare(`UPDATE artifact_uploads SET state = ?, size = ?, claim_expires_at = NULL
    WHERE upload_id = ? AND state = ? AND claim_fence = ? AND claim_expires_at > ?
      AND provider_upload_id = ? AND object_key = ? AND experiment_id = ? AND run_id = ? AND ${permission}`)
    .bind(action === 'complete' ? 'available' : 'aborted', result.size ?? null, row.upload_id, state, row.claim_fence + 1, settled,
      row.provider_upload_id, row.object_key, identity.experiment, identity.run, identity.digest, settled, identity.experiment, 'upload').run();
  return changed.meta.changes ? Response.json({}) : unavailable();
}

// Private, explicitly invoked PoC maintenance. Neither time nor upload identity
// comes from the request. Only a positive storage response settles an abort.
export async function expireUploads(env, digest, experiment) {
  const now = Math.floor(Date.now() / 1000);
  const credential = await env.DB.prepare(`SELECT c.id FROM credentials c JOIN permissions p ON p.credential_id = c.id
    WHERE c.digest = ? AND c.revoked = 0 AND c.expires_at > ? AND p.experiment_id = ? AND p.action = 'upload'`)
    .bind(digest, now, experiment).first();
  if (!credential) return denied();
  if (!env.TRANSFER || !env.GRANT_SIGNING_KEY) return unavailable();
  const rows = await env.DB.prepare(`SELECT * FROM artifact_uploads
    WHERE experiment_id = ? AND state = 'uploading' AND ${eligible}
      AND EXISTS (SELECT 1 FROM runs r WHERE r.run_id = artifact_uploads.run_id AND r.experiment_id = artifact_uploads.experiment_id)
    ORDER BY upload_expires_at, upload_id LIMIT 8`).bind(experiment, now).all();
  let aborted = 0;
  for (const row of rows.results) {
    const identity = { id: credential.id, digest, experiment, run: row.run_id, role: 'upload' };
    const response = await finishUpload(env, identity, row, 'abort', null, true);
    if (response.ok) aborted++;
    else if (response.status !== 409) return unavailable();
  }
  return Response.json({ selected: rows.results.length, aborted });
}

// Explicit private operator entry point; caller supplies a verified upload identity.
export async function reconcileUpload(env, identity, uploadId) {
  const now = Math.floor(Date.now() / 1000);
  if (!identity || identity.role !== 'upload') return denied();
  const authorized = await env.DB.prepare(`SELECT c.id FROM credentials c JOIN permissions p ON p.credential_id = c.id
    WHERE c.id = ? AND c.digest = ? AND c.revoked = 0 AND c.expires_at > ? AND p.experiment_id = ? AND p.action = 'upload'`)
    .bind(identity.id, identity.digest, now, identity.experiment).first();
  if (!authorized) return denied();
  const row = await env.DB.prepare(`SELECT * FROM artifact_uploads WHERE upload_id = ?
    AND experiment_id = ? AND run_id = ?`).bind(uploadId, identity.experiment, identity.run).first();
  if (!row) return error(404, 'RESOURCE_DOES_NOT_EXIST', 'Upload not found');
  if (row.state === 'available' || row.state === 'aborted') return Response.json({ state: row.state });
  if (row.state !== 'completing') return error(409, 'INVALID_STATE', 'Upload cannot be reconciled');
  const claimed = await env.DB.prepare(`UPDATE artifact_uploads SET claim_fence = claim_fence + 1, claim_expires_at = ?
    WHERE upload_id = ? AND state = 'completing' AND claim_fence = ? AND claim_expires_at <= ? AND ${permission}`)
    .bind(now + 30, uploadId, row.claim_fence, now, identity.digest, now, identity.experiment, 'upload').run();
  if (!claimed.meta.changes) return error(409, 'INVALID_STATE', 'Upload claim unavailable');
  const fence = row.claim_fence + 1;
  const resource = `${row.experiment_id}/${row.run_id}/${row.path}`;
  const response = await invoke(env, identity, 'inspect', resource, { uploadId, providerUploadId: row.provider_upload_id, key: row.object_key, ...profileFor(row) });
  if (!response.ok) return unavailable();
  const observed = await response.json();
  if (observed.state !== 'complete' || observed.writeId !== uploadId || !Number.isSafeInteger(observed.size) || observed.size < 0) {
    return error(409, 'INVALID_STATE', 'Upload outcome remains uncertain');
  }
  const committed = await env.DB.prepare(`UPDATE artifact_uploads SET state = 'available', size = ?, claim_expires_at = NULL
    WHERE upload_id = ? AND state = 'completing' AND claim_fence = ? AND claim_expires_at > ? AND ${permission}`)
    .bind(observed.size, uploadId, fence, Math.floor(Date.now() / 1000), identity.digest, Math.floor(Date.now() / 1000), identity.experiment, 'upload').run();
  return committed.meta.changes ? Response.json({ state: 'available' }) : unavailable();
}

// Private maintenance primitive. Claiming hides a generation before deletion.
// The pin check and transition are one database write, so a concurrent version
// snapshot and this claim cannot both win. A caller must separately establish
// exact-object deletion and recovery before exposing a purge operation.
export async function claimArtifactPurge(env, identity, uploadId) {
  if (!identity || identity.role !== 'purge') return denied();
  // Do not create tombstones until the corresponding snapshot trigger exists.
  try {
    if (!await env.DB.prepare('SELECT version FROM artifact_purge_safety WHERE version=1').bind().first()) return unavailable();
  } catch { return unavailable(); }
  const now = Math.floor(Date.now() / 1000);
  const actor = await env.DB.prepare(`SELECT c.id FROM credentials c JOIN permissions p ON p.credential_id=c.id
    WHERE c.id=? AND c.digest=? AND c.revoked=0 AND c.expires_at>? AND p.experiment_id=? AND p.action='purge'`)
    .bind(identity.id, identity.digest, now, identity.experiment).first();
  if (!actor) return denied();
  const claimed = await env.DB.prepare(`UPDATE artifact_uploads SET state='purge-claimed', claim_fence=claim_fence+1
    WHERE upload_id=? AND experiment_id=? AND run_id=? AND state='available'
      AND NOT EXISTS (SELECT 1 FROM model_version_files f WHERE f.upload_id=artifact_uploads.upload_id)
      AND NOT EXISTS (SELECT 1 FROM artifact_uploads active
        WHERE active.experiment_id=artifact_uploads.experiment_id AND active.run_id=artifact_uploads.run_id
          AND active.path=artifact_uploads.path AND active.state IN ('reserved','uploading','completing','aborting'))
      AND ${permission}`).bind(uploadId, identity.experiment, identity.run,
        identity.digest, now, identity.experiment, 'purge').run();
  return claimed.meta.changes ? Response.json({state:'purge-claimed'}) : error(409,'INVALID_STATE','Purge claim unavailable');
}

// Reconcile only through a provider that atomically compares the generation's
// write identity before deletion. An unavailable or ambiguous result retains
// the claim. A later attempt can prove the same key absent or delete it once.
export async function reconcileArtifactPurge(env, identity, uploadId) {
  if (!identity || identity.role !== 'purge') return denied();
  // Do not create tombstones until the corresponding snapshot trigger exists.
  try {
    if (!await env.DB.prepare('SELECT version FROM artifact_purge_safety WHERE version=1').bind().first()) return unavailable();
  } catch { return unavailable(); }
  const now = Math.floor(Date.now() / 1000);
  const actor = await env.DB.prepare(`SELECT c.id FROM credentials c JOIN permissions p ON p.credential_id=c.id
    WHERE c.id=? AND c.digest=? AND c.revoked=0 AND c.expires_at>? AND p.experiment_id=? AND p.action='purge'`)
    .bind(identity.id, identity.digest, now, identity.experiment).first();
  if (!actor) return denied();
  const row = await env.DB.prepare(`SELECT * FROM artifact_uploads WHERE upload_id=? AND experiment_id=? AND run_id=?`)
    .bind(uploadId, identity.experiment, identity.run).first();
  if (!row) return error(404, 'RESOURCE_DOES_NOT_EXIST', 'Generation not found');
  if (row.state === 'purged') return Response.json({state:'purged'});
  if (row.state !== 'purge-claimed') return error(409, 'INVALID_STATE', 'Generation has no purge claim');
  const won = await env.DB.prepare(`UPDATE artifact_uploads SET claim_fence=claim_fence+1, claim_expires_at=?
    WHERE upload_id=? AND experiment_id=? AND run_id=? AND state='purge-claimed' AND claim_fence=?
      AND (claim_expires_at IS NULL OR claim_expires_at<=?) AND ${permission}`)
    .bind(now+30, uploadId, identity.experiment, identity.run, row.claim_fence, now,
      identity.digest, now, identity.experiment, 'purge').run();
  if (!won.meta.changes) return error(409, 'INVALID_STATE', 'Purge claim unavailable');
  const fence = row.claim_fence + 1;
  const response = await invoke(env, identity, 'conditional-purge', `${row.experiment_id}/${row.run_id}/${row.path}`,
    { uploadId, key:row.object_key, protocol:'conditional-delete-v1', ...profileFor(row) });
  if (!response.ok) return unavailable();
  let outcome;
  try { outcome = await response.json(); } catch { return unavailable(); }
  if (!outcome || !['deleted','absent'].includes(outcome.state)) return unavailable();
  const settled = Math.floor(Date.now()/1000);
  const updated = await env.DB.prepare(`UPDATE artifact_uploads SET state='purged', claim_expires_at=NULL
    WHERE upload_id=? AND experiment_id=? AND run_id=? AND state='purge-claimed' AND claim_fence=?
      AND claim_expires_at>? AND ${permission}`)
    .bind(uploadId, identity.experiment, identity.run, fence, settled,
      identity.digest, settled, identity.experiment, 'purge').run();
  return updated.meta.changes ? Response.json({state:'purged'}) : unavailable();
}
