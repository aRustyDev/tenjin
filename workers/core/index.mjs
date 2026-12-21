import { observed } from '../observability.mjs';
import { registryRequest, registryRoutes } from './registry.mjs';
import { trackingRoutes, handleTracking, browserRunSearch, readExperiment } from './tracking.mjs';
import { artifactRequest, expireUploads, reconcileUpload } from './artifacts.mjs';
const json = (status, error_code, message) => Response.json({ error_code, message }, { status });
const encoder = new TextEncoder();

async function tokenDigest(authorization) {
  if (!authorization || !/^Bearer [A-Za-z0-9._~-]{16,256}$/.test(authorization)) return null;
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(authorization.slice(7)));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

// Authorization is evaluated in the same D1 statement as the protected write.
const permitted = `EXISTS (SELECT 1 FROM credentials c JOIN permissions p ON p.credential_id = c.id
  WHERE c.digest = ? AND c.revoked = 0 AND c.expires_at > ? AND p.experiment_id = ? AND p.action = ?)`;

export default {
  fetch: observed('core', 'fetch', async (request, env) => {
    const digest = await tokenDigest(request.headers.get('authorization'));
    if (!digest) return json(401, 'UNAUTHENTICATED', 'Authentication required');
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/internal/browser/runs/search') return browserRunSearch(url, env.DB, digest, env.SEARCH_CURSOR_KEY);
    const expiry = request.method === 'POST' && url.pathname.match(/^\/internal\/artifacts\/expire\/([A-Za-z0-9_-]{1,128})$/);
    if (expiry) {
      try { return await expireUploads(env, digest, expiry[1]); }
      catch { return json(503, 'TEMPORARILY_UNAVAILABLE', 'Artifact service unavailable'); }
    }
    // Only a private Core binding can reach this operator route. Gateway has no matching route.
    const reconciliation = request.method === 'POST' && url.pathname.match(/^\/internal\/artifacts\/reconcile\/([0-9a-f-]{36})$/);
    if (reconciliation) {
      try {
        const row = await env.DB.prepare('SELECT experiment_id, run_id FROM artifact_uploads WHERE upload_id = ?')
          .bind(reconciliation[1]).first();
        const credential = await env.DB.prepare('SELECT id FROM credentials WHERE digest = ? AND revoked = 0 AND expires_at > ?')
          .bind(digest, Math.floor(Date.now() / 1000)).first();
        if (!row || !credential) return json(404, 'RESOURCE_DOES_NOT_EXIST', 'Upload not found');
        return await reconcileUpload(env, { id: credential.id, digest, role: 'upload', run: row.run_id, experiment: row.experiment_id }, reconciliation[1]);
      } catch { return json(503, 'TEMPORARILY_UNAVAILABLE', 'Artifact service unavailable'); }
    }
    // Keep the P05 synthetic identity probe available alongside the P07 routes.
    const isLegacyProbe = /^\/api\/2\.0\/mlflow-artifacts\/mpu\/create\/experiments\/[A-Za-z0-9_-]+$/.test(url.pathname);
    const trackingList = request.method === 'GET' && (url.pathname === '/api/2.0/mlflow/artifacts/list' ||
      /^\/api\/2\.0\/mlflow\/logged-models\/[A-Za-z0-9_-]{1,128}\/artifacts\/directories$/.test(url.pathname));
    if (!isLegacyProbe && (trackingList || url.pathname === '/api/3.0/mlflow/server-info' || url.pathname.startsWith('/api/2.0/mlflow-artifacts/'))) {
      try { return await artifactRequest(request, env, digest) ?? json(404, 'ENDPOINT_NOT_FOUND', 'Unsupported endpoint'); }
      catch { return json(503, 'TEMPORARILY_UNAVAILABLE', 'Artifact service unavailable'); }
    }
    if (registryRoutes.has(`${request.method} ${url.pathname}`)) {
      return registryRequest(request, env.DB, digest, env.SEARCH_CURSOR_KEY);
    }
    const now = Math.floor(Date.now() / 1000);
    const modelWrite = /^(?:(?:PATCH|DELETE) [A-Za-z0-9_-]{1,128}|PATCH [A-Za-z0-9_-]{1,128}\/tags|DELETE [A-Za-z0-9_-]{1,128}\/tags\/[^/]+|POST [A-Za-z0-9_-]{1,128}\/params)$/;
    const modelPath = '/api/2.0/mlflow/logged-models/';
    if (url.pathname.startsWith(modelPath) && modelWrite.test(request.method+' '+url.pathname.slice(modelPath.length))) {
      return handleTracking(request,env.DB,digest,now,env.SEARCH_CURSOR_KEY);
    }
    if (trackingRoutes.has(`${request.method} ${url.pathname}`) || (request.method === 'GET' && /^\/api\/2\.0\/mlflow\/logged-models\/[A-Za-z0-9_-]{1,128}$/.test(url.pathname))) {
      return handleTracking(request, env.DB, digest, now, env.SEARCH_CURSOR_KEY);
    }
    let resource;
    let action;
    let payload;
    if (request.method === 'GET' && url.pathname === '/api/2.0/mlflow/experiments/get') {
      resource = url.searchParams.get('experiment_id');
      action = 'read';
    } else if (request.method === 'POST' && url.pathname === '/api/2.0/mlflow/experiments/set-experiment-tag') {
      if (!request.body) return json(400, 'INVALID_PARAMETER_VALUE', 'Invalid JSON');
      const reader = request.body.getReader();
      const chunks = [];
      let length = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > 4096) {
          await reader.cancel();
          return json(400, 'INVALID_PARAMETER_VALUE', 'Invalid request size');
        }
        chunks.push(value);
      }
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      try { payload = JSON.parse(new TextDecoder().decode(bytes)); } catch { return json(400, 'INVALID_PARAMETER_VALUE', 'Invalid JSON'); }
      resource = payload?.experiment_id;
      action = 'write';
      if (typeof payload?.key !== 'string' || !payload.key || payload.key.length > 250 ||
          typeof payload?.value !== 'string' || payload.value.length > 500) {
        return json(400, 'INVALID_PARAMETER_VALUE', 'Invalid tag');
      }
    } else {
      const match = request.method === 'POST' && url.pathname.match(/^\/api\/2\.0\/mlflow-artifacts\/mpu\/create\/experiments\/([A-Za-z0-9_-]+)$/);
      if (!match) return json(404, 'ENDPOINT_NOT_FOUND', 'Unsupported endpoint');
      resource = match[1];
      action = 'upload';
    }
    if (typeof resource !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(resource)) {
      return json(400, 'INVALID_PARAMETER_VALUE', 'Invalid experiment ID');
    }
    try {
      if (action === 'write') {
        const result = await env.DB.prepare(`INSERT INTO experiment_tags (experiment_id, key, value)
          SELECT ?, ?, ? WHERE ${permitted} AND EXISTS (SELECT 1 FROM experiments WHERE experiment_id = ?)
          ON CONFLICT(experiment_id, key) DO UPDATE SET value = excluded.value`)
          .bind(resource, payload.key, payload.value, digest, now, resource, action, resource).run();
        if (!result.meta.changes) return json(403, 'PERMISSION_DENIED', 'Permission denied');
        return Response.json({});
      }
      const allowed = await env.DB.prepare(`SELECT 1 AS allowed WHERE ${permitted}`)
        .bind(digest, now, resource, action).first();
      if (!allowed) return json(403, 'PERMISSION_DENIED', 'Permission denied');
      if (action === 'upload') return json(501, 'NOT_IMPLEMENTED', 'Artifact transfer is not available');
      return await readExperiment(env.DB,digest,{id:resource});
    } catch (reason) {
      if (String(reason).includes('inactive experiment')) return json(400,'INVALID_PARAMETER_VALUE','Experiment is deleted');
      return json(503, 'TEMPORARILY_UNAVAILABLE', 'Core unavailable');
    }
  }),
};
