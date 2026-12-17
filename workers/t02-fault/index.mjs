// Qualification-only service: installed between private Gateway and Core.
// It cannot be addressed directly without a service binding.
export default {
  async fetch(request, env) {
    if (!/^t02-fixture-model-[0-9a-f]{32}$/.test(env.T02_MODEL || ''))
      return new Response('fixture not configured', {status: 503});
    const path = new URL(request.url).pathname;
    let inject = false;
    if (request.method === 'POST' && path === '/api/2.0/mlflow/model-versions/create') {
      const body = await request.clone().json().catch(() => null);
      inject = body?.name === env.T02_MODEL && typeof body.source === 'string' &&
        /^runs:\/[a-zA-Z0-9_-]{1,128}\/lost$/.test(body.source);
    }
    if (inject) {
      // The cardinality check and increment must share one SQLite statement.
      const result = await env.DB.prepare('UPDATE t02_fault_attempts SET n=n+1 WHERE (SELECT count(*) FROM t02_fault_attempts)=1').run();
      if (result?.meta?.changes !== 1) throw new Error('fault counter unavailable or ambiguous');
    }
    const response = await env.CORE.fetch(request);
    if (inject && response.ok) throw new Error('injected lost response after commit');
    return response;
  }
};
