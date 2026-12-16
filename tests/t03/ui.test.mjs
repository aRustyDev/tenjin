import test from 'node:test';
import assert from 'node:assert/strict';
import ui from '../../workers/ui/local-search.mjs';

test('SSR escapes projected data and disables browser mutation', async () => {
  const env = {
    AUTH:{async fetch(){return new Response(null,{headers:{authorization:'Bearer synthetic-fixture-token'}});}},
    CORE:{async fetch(req){assert.equal(req.headers.get('authorization'),'Bearer synthetic-fixture-token');return Response.json({registered_models:[{name:'<script>alert(1)</script>'}]});}},
  };
  const response = await ui.fetch(new Request('http://localhost/'),env);
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  assert.match(response.headers.get('content-security-policy'),/default-src 'none'/);
  const html = await response.text();
  assert.match(html,/&lt;script&gt;/);
  assert.doesNotMatch(html,/<script>/);
  assert.equal((await ui.fetch(new Request('http://localhost/',{method:'POST'}),env)).status,405);
  env.AUTH.fetch = async () => new Response(null,{status:401});
  assert.equal((await ui.fetch(new Request('http://localhost/'),env)).status,401);
});
