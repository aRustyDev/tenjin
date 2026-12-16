// Local fixture only. AUTH is a trusted test binding; no Access verifier or
// deployment configuration is provided by this prototype.
const escape = text => String(text).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const privateHeaders = {'cache-control':'private, no-store'};
const hydrateRuns = `(() => {
  const data = JSON.parse(document.getElementById('run-data').textContent);
  document.getElementById('run-count').textContent = String(data.total);
  const suggestions = document.getElementById('run-suggestions');
  for (const name of data.suggestions || []) {
    const item = document.createElement('li'); item.textContent = name; suggestions.appendChild(item);
  }
  document.documentElement.dataset.hydrated = 'true';
})();`;
const sameToken = (a,b) => {
  if (!a || !b || a.length !== b.length || a.length > 256) return false;
  let diff=0;
  for (let i=0;i<a.length;i++) diff |= a.charCodeAt(i)^b.charCodeAt(i);
  return diff === 0;
};

export default {
  async fetch(request, env) {
    const session = await env.AUTH.fetch(request);
    const authorization = session.headers.get('authorization');
    if (!session.ok || !authorization) return new Response('Unauthorized',{status:401,headers:{'cache-control':'private, no-store'}});
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/assets/runs-hydrate.js') {
      return new Response(hydrateRuns,{headers:{...privateHeaders,'content-type':'application/javascript; charset=utf-8','x-content-type-options':'nosniff'}});
    }
    if (request.method === 'POST' && url.pathname === '/runs/tags') {
      // The trusted auth binding must provide the session-bound CSRF value.
      if (request.headers.get('origin') !== url.origin || !sameToken(request.headers.get('x-csrf-token'),session.headers.get('x-csrf-token'))) return new Response('Forbidden',{status:403,headers:privateHeaders});
      const reader=request.body?.getReader();
      if (!reader) return new Response('Invalid request',{status:400,headers:privateHeaders});
      const chunks=[]; let size=0;
      while (true) {
        const {done,value}=await reader.read(); if (done) break;
        size+=value.byteLength; if (size>8192) {await reader.cancel();return new Response('Invalid request',{status:400,headers:privateHeaders});}
        chunks.push(value);
      }
      let body;
      try { const bytes=new Uint8Array(size);let offset=0;for(const part of chunks){bytes.set(part,offset);offset+=part.length;}body=JSON.parse(new TextDecoder().decode(bytes)); }
      catch {return new Response('Invalid request',{status:400,headers:privateHeaders});}
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).sort().join(',') !== 'key,run_id,value' || typeof body.run_id !== 'string' || typeof body.key !== 'string' || typeof body.value !== 'string') return new Response('Invalid request',{status:400,headers:privateHeaders});
      const response=await env.CORE.fetch(new Request('http://core.local/api/2.0/mlflow/runs/set-tag',{method:'POST',headers:{authorization,'content-type':'application/json'},body:JSON.stringify(body)}));
      return new Response(response.body,{status:response.status,headers:{...privateHeaders,'content-type':'application/json'}});
    }
    if (request.method !== 'GET') return new Response('Method not allowed', {status:405,headers:{allow:'GET','cache-control':'private, no-store'}});
    if (url.pathname === '/runs') {
      const target=new URL('http://core.local/internal/browser/runs/search');
      target.search=url.search;
      const upstream=await env.CORE.fetch(new Request(target,{headers:{authorization}}));
      if (!upstream.ok) return new Response('Search unavailable',{status:upstream.status,headers:privateHeaders});
      const result=await upstream.json();
      const rows=(result.runs || []).map(run=>`<li>${escape(run.run_name)}</li>`).join('');
      // Escape HTML-significant bytes even in non-executable hydration data.
      const data=JSON.stringify(result).replace(/[<>&]/g,c=>({'<':'\\u003c','>':'\\u003e','&':'\\u0026'}[c]));
      return new Response(`<!doctype html><title>Runs</title><ul>${rows}</ul><span id="run-count"></span><ul id="run-suggestions"></ul><script type="application/json" id="run-data">${data}</script><script src="/assets/runs-hydrate.js" defer></script>`,{headers:{...privateHeaders,'content-type':'text/html; charset=utf-8','content-security-policy':"default-src 'none'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'",'x-content-type-options':'nosniff'}});
    }
    const target = new URL('http://core.local/api/2.0/mlflow/registered-models/search');
    for (const name of ['max_results','page_token','filter']) if (url.searchParams.has(name)) target.searchParams.set(name,url.searchParams.get(name));
    const upstream = await env.CORE.fetch(new Request(target,{headers:{authorization}}));
    if (!upstream.ok) return new Response('Search unavailable',{status:upstream.status,headers:{'cache-control':'private, no-store'}});
    const result = await upstream.json();
    const rows = (result.registered_models || []).map(model=>`<li>${escape(model.name)}</li>`).join('');
    return new Response(`<!doctype html><title>Registry</title><ul>${rows}</ul>`,{headers:{'content-type':'text/html; charset=utf-8','cache-control':'private, no-store','content-security-policy':"default-src 'none'; base-uri 'none'; frame-ancestors 'none'",'x-content-type-options':'nosniff'}});
  },
};
