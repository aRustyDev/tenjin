import { observed } from '../observability.mjs';
// P05 supports only the explicitly listed scoped SDK operations.
const routes = new Map([
  ...['registered-models/create', 'model-versions/create', 'registered-models/alias']
    .map(path => [`POST /api/2.0/mlflow/${path}`, 'registry']),
  ...['registered-models/get', 'registered-models/search', 'model-versions/get', 'model-versions/get-download-uri', 'registered-models/alias']
    .map(path => [`GET /api/2.0/mlflow/${path}`, 'registry']),
  ['GET /api/2.0/mlflow/experiments/get', 'read'],
  ['POST /api/2.0/mlflow/experiments/set-experiment-tag', 'write'],
  ...['experiments/create', 'runs/create', 'runs/log-parameter', 'runs/log-metric', 'runs/set-tag'].map(path => [`POST /api/2.0/mlflow/${path}`, 'tracking']),
  ['POST /api/2.0/mlflow/runs/search', 'tracking'],
  ...['runs/log-inputs', 'runs/outputs', 'logged-models'].map(path => [`POST /api/2.0/mlflow/${path}`, 'tracking']),
  ['GET /api/2.0/mlflow/runs/get', 'tracking'],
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
    const loggedModel = request.method === 'GET' && /^\/api\/2\.0\/mlflow\/logged-models\/[A-Za-z0-9_-]{1,128}$/.test(url.pathname);
    if (!routes.has(route) && !loggedModel && !isTransfer && !isArtifact) {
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
      return await env.CORE.fetch(new Request(request.url, {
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
