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

test('run hydration escapes script terminators and tag writes require session CSRF and origin', async () => {
  let writes=0;
  const env={AUTH:{async fetch(){return new Response(null,{headers:{authorization:'Bearer synthetic-fixture-token','x-csrf-token':'session-secret'}});}},
    CORE:{async fetch(request){if(request.method==='POST'){writes++;return Response.json({});}return Response.json({runs:[{run_name:'</script><script>alert(1)</script>'}],total:1,suggestions:[]});}}};
  const page=await ui.fetch(new Request('http://localhost/runs'),env);
  const html=await page.text();
  assert.doesNotMatch(html,/<script>alert\(1\)<\/script>/);
  assert.match(html,/\\u003c\/script\\u003e/);
  const make=(origin,csrf)=>new Request('http://localhost/runs/tags',{method:'POST',headers:{origin,'x-csrf-token':csrf},body:JSON.stringify({run_id:'a',key:'k',value:'v'})});
  assert.equal((await ui.fetch(make('http://attacker.test','session-secret'),env)).status,403);
  assert.equal((await ui.fetch(make('http://localhost','wrong'),env)).status,403);
  assert.equal(writes,0);
  assert.equal((await ui.fetch(make('http://localhost','session-secret'),env)).status,200);
  assert.equal(writes,1);
});
