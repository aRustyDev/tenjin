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

test('download requires a scoped session and an allowed Transfer URL', async () => {
  let calls=0;
  const env={LOCAL_LOOPBACK_DOWNLOADS:'1',AUTH:{async fetch(){return new Response(null,{headers:{authorization:'Bearer synthetic-fixture-token'}});}},
    CORE:{async fetch(req){calls++;assert.match(req.url,/presigned\/experiments\/ex\/runs\/run\/artifacts\/file.html$/);return Response.json({url:'http://127.0.0.1:1234/signed'});}}};
  const path='http://localhost/runs/download?experiment=ex&run=run&path=file.html';
  const result=await ui.fetch(new Request(path),env);
  assert.equal(result.status,302);assert.equal(result.headers.get('location'),'http://127.0.0.1:1234/signed');assert.equal(result.headers.get('cache-control'),'private, no-store');
  assert.equal((await ui.fetch(new Request(path+'&path=other'),env)).status,400);
  assert.equal((await ui.fetch(new Request('http://localhost/runs/download?experiment=ex&run=run&path=../file'),env)).status,400);
  assert.equal(calls,1);
  env.CORE.fetch=async()=>Response.json({url:'http://127.0.0.1:1234/signed',headers:{}});
  assert.equal((await ui.fetch(new Request(path),env)).status,302);
  for (const headers of [{authorization:'secret'},null,[], 'invalid']) {
    env.CORE.fetch=async()=>Response.json({url:'http://127.0.0.1:1234/signed',headers});
    const denied=await ui.fetch(new Request(path),env);
    assert.equal(denied.status,503);assert.equal(denied.headers.get('location'),null);
  }
  env.CORE.fetch=async()=>Response.json({url:'http://attacker.invalid/'});
  assert.equal((await ui.fetch(new Request(path),env)).status,503);
  env.AUTH.fetch=async()=>new Response(null,{status:401});
  assert.equal((await ui.fetch(new Request(path),env)).status,401);
});
