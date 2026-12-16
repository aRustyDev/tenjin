// Local fixture only. AUTH is a trusted test binding; no Access verifier or
// deployment configuration is provided by this prototype.
const escape = text => String(text).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

export default {
  async fetch(request, env) {
    if (request.method !== 'GET') return new Response('Method not allowed', {status:405,headers:{allow:'GET','cache-control':'private, no-store'}});
    const session = await env.AUTH.fetch(request);
    const authorization = session.headers.get('authorization');
    if (!session.ok || !authorization) return new Response('Unauthorized',{status:401,headers:{'cache-control':'private, no-store'}});
    const url = new URL(request.url);
    const target = new URL('http://core.local/api/2.0/mlflow/registered-models/search');
    for (const name of ['max_results','page_token','filter']) if (url.searchParams.has(name)) target.searchParams.set(name,url.searchParams.get(name));
    const upstream = await env.CORE.fetch(new Request(target,{headers:{authorization}}));
    if (!upstream.ok) return new Response('Search unavailable',{status:upstream.status,headers:{'cache-control':'private, no-store'}});
    const result = await upstream.json();
    const rows = (result.registered_models || []).map(model=>`<li>${escape(model.name)}</li>`).join('');
    return new Response(`<!doctype html><title>Registry</title><ul>${rows}</ul>`,{headers:{'content-type':'text/html; charset=utf-8','cache-control':'private, no-store','content-security-policy':"default-src 'none'; base-uri 'none'; frame-ancestors 'none'",'x-content-type-options':'nosniff'}});
  },
};
