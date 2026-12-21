import { observed } from '../observability.mjs';
// P05 supports only the explicitly listed scoped SDK operations.
const routes = new Map([
  ...['registered-models/create', 'model-versions/create', 'registered-models/alias',
      'registered-models/rename', 'registered-models/set-tag', 'model-versions/set-tag']
    .map(path => [`POST /api/2.0/mlflow/${path}`, 'registry']),
  ...['registered-models/update', 'model-versions/update']
    .map(path => [`PATCH /api/2.0/mlflow/${path}`, 'registry']),
  ...['registered-models/delete', 'registered-models/delete-tag', 'registered-models/alias',
      'model-versions/delete', 'model-versions/delete-tag']
    .map(path => [`DELETE /api/2.0/mlflow/${path}`, 'registry']),
  ...['registered-models/get', 'registered-models/search', 'model-versions/get', 'model-versions/get-download-uri', 'registered-models/alias', 'model-versions/search']
    .map(path => [`GET /api/2.0/mlflow/${path}`, 'registry']),
  ['GET /api/2.0/mlflow/experiments/get', 'read'],
  ['GET /api/2.0/mlflow/artifacts/list', 'read'],
  ['GET /api/2.0/mlflow/experiments/search', 'tracking'],
  ...['search','update','delete','restore','delete-experiment-tag']
    .map(action => [`POST /api/2.0/mlflow/experiments/${action}`, 'tracking']),
  ['POST /api/2.0/mlflow/experiments/set-experiment-tag', 'write'],
  ...['experiments/create', 'runs/create', 'runs/log-parameter', 'runs/log-metric', 'runs/set-tag'].map(path => [`POST /api/2.0/mlflow/${path}`, 'tracking']),
  ['POST /api/2.0/mlflow/runs/search', 'tracking'],
  ...['runs/update','runs/delete','runs/restore','runs/delete-tag','runs/log-batch','logged-models/search']
    .map(path => [`POST /api/2.0/mlflow/${path}`,'tracking']),
  ...['runs/log-inputs', 'runs/outputs', 'logged-models'].map(path => [`POST /api/2.0/mlflow/${path}`, 'tracking']),
  ['GET /api/2.0/mlflow/runs/get', 'tracking'],
  ['GET /api/2.0/mlflow/metrics/get-history', 'tracking'],
  ['GET /api/2.0/mlflow/experiments/get-by-name', 'tracking'],
]);

export default {
  fetch: observed('gateway', 'fetch', async (request, env) => {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;
    const isTransfer = request.method === 'POST' &&
      /^\/api\/2\.0\/mlflow-artifacts\/mpu\/create\/experiments\/[A-Za-z0-9_-]+$/.test(url.pathname);
    const isArtifact = (request.method === 'GET' && (url.pathname === '/api/3.0/mlflow/server-info' ||
      url.pathname === '/api/2.0/mlflow-artifacts/artifacts' || url.pathname.startsWith('/api/2.0/mlflow-artifacts/presigned/'))) ||
      (request.method === 'POST' && /^\/api\/2\.0\/mlflow-artifacts\/mpu\/(create|complete|abort)\//.test(url.pathname));
    const loggedModel = request.method === 'GET' && /^\/api\/2\.0\/mlflow\/logged-models\/[A-Za-z0-9_-]{1,128}(?:\/artifacts\/directories)?$/.test(url.pathname);
    const modelWrite = /^(?:PATCH|DELETE) \/api\/2\.0\/mlflow\/logged-models\/[A-Za-z0-9_-]{1,128}$/.test(route) ||
      /^PATCH \/api\/2\.0\/mlflow\/logged-models\/[A-Za-z0-9_-]{1,128}\/tags$/.test(route) ||
      /^DELETE \/api\/2\.0\/mlflow\/logged-models\/[A-Za-z0-9_-]{1,128}\/tags\/[^/]+$/.test(route) ||
      /^POST \/api\/2\.0\/mlflow\/logged-models\/[A-Za-z0-9_-]{1,128}\/params$/.test(route);
    // Only the isolated local fixture supplies this private service.
    const webhook = env.WEBHOOK_ADMIN && (
      /^(GET|POST) \/api\/2\.0\/mlflow\/webhooks$/.test(route) ||
      /^(GET|PATCH|DELETE) \/api\/2\.0\/mlflow\/webhooks\/[A-Za-z0-9_-]{1,128}$/.test(route) ||
      /^POST \/api\/2\.0\/mlflow\/webhooks\/[A-Za-z0-9_-]{1,128}\/test$/.test(route));
    if (!routes.has(route) && !loggedModel && !modelWrite && !isTransfer && !isArtifact && !webhook) {
      return Response.json({ error_code: 'ENDPOINT_NOT_FOUND', message: 'Unsupported endpoint' }, { status: 404 });
    }
    const authorization = request.headers.get('authorization');
    if (!authorization || !/^Bearer [A-Za-z0-9._~-]{16,256}$/.test(authorization)) {
      return Response.json({ error_code: 'UNAUTHENTICATED', message: 'Authentication required' }, { status: 401 });
    }
    // Only the credential and content type cross the boundary. Caller-supplied
    // identity and forwarding headers never establish authority.
    const headers = new Headers({ authorization });
    if (request.headers.has('content-type')) headers.set('content-type', request.headers.get('content-type'));
    try {
      const service = webhook ? env.WEBHOOK_ADMIN : env.CORE;
      return await service.fetch(new Request(request.url, {
        method: request.method,
        headers,
        body: request.body,
        ...(request.body ? { duplex: 'half' } : {}),
      }));
    } catch {
      return Response.json({ error_code: 'TEMPORARILY_UNAVAILABLE', message: 'Core unavailable' }, { status: 503 });
    }
  }),
};
