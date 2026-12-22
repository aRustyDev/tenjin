import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {startBinding} from '../../scripts/t02-d1/binding.mjs';
import ui from '../../workers/ui/local-search.mjs';
import {handleTracking} from '../../workers/core/tracking.mjs';

const root=fileURLToPath(new URL('../..',import.meta.url));
const read=path=>readFileSync(root+'/'+path,'utf8');
const cursorKey='b1'.repeat(32);
const binding=await startBinding({mode:'local',cursorKey});
try {
  const {db}=binding;
  const manifest=JSON.parse(read('scripts/t02-d1/manifest.json'));
  for (const path of [...manifest.fresh,...manifest.lineage,'workers/core/migrations/0016_experiment_lifecycle.sql','workers/core/migrations/0018_run_lifecycle.sql']) {
    for (const statement of read(path).replace(/^--.*$/gm,'').match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g) || []) if(statement.trim()) await db.prepare(statement).run();
  }
  const token='synthetic-browser-token-123';
  const digest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))).toString('hex');
  await db.prepare("INSERT INTO credentials VALUES ('a',?,0,unixepoch()+300)").bind(digest).run();
  for (const [id,name] of [['a','visible'],['b','hidden']]) {
    await db.prepare('INSERT INTO experiments VALUES (?,?)').bind(id,name).run();
    for (const suffix of ['1','2']) {
      await db.prepare('INSERT INTO runs VALUES (?,?,?,1,?)').bind(id+suffix,id,'user',name+suffix).run();
      await db.prepare('INSERT INTO run_tags VALUES (?,?,?)').bind(id+suffix,'region','north').run();
    }
  }
  for (const action of ['read','write']) await db.prepare('INSERT INTO permissions VALUES (?,?,?)').bind('a','a',action).run();
  const child=spawn(process.env.PYTHON || 'python3',[root+'/tests/t03/sdk-search.py'],{stdio:'inherit',env:{PATH:process.env.PATH,TENJIN_URL:binding.url,MLFLOW_TRACKING_TOKEN:token,MLFLOW_DISABLE_AGENT_HINT:'1',MLFLOW_HTTP_REQUEST_MAX_RETRIES:'0'}});
  assert.equal(await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',resolve);}),0);
  const core=await binding.gateway; // gateway deliberately does not expose the private Browser route
  assert.equal((await core.fetch(new Request('http://localhost/internal/browser/runs/search',{headers:{authorization:'Bearer '+token}}))).status,404);
  // Use the actual Core Worker through its private binding.
  const doSearch=query=>binding.core.fetch(new Request('http://core.local/internal/browser/runs/search?'+query,{headers:{authorization:'Bearer '+token}}));
  assert.equal((await doSearch('')).status,200);
  let response=await doSearch('q=north&tag_key=region&tag_value=north&limit=1');
  assert.equal(response.status,200);let data=await response.json();
  assert.equal(data.total,2);assert.deepEqual(data.suggestions,['visible1','visible2']);assert.deepEqual(data.runs.map(r=>r.run_id),['a1']);
  let cursor=data.next_cursor;assert.ok(cursor);
  const otherToken='other-synthetic-browser-token-123';
  const otherDigest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(otherToken))).toString('hex');
  await db.prepare("INSERT INTO credentials VALUES ('other',?,0,unixepoch()+300)").bind(otherDigest).run();
  const sdkSearch=(bearer,body)=>binding.gateway.fetch(new Request('http://localhost/api/2.0/mlflow/runs/search',{method:'POST',headers:{authorization:'Bearer '+bearer,'content-type':'application/json'},body:JSON.stringify(body)}));
  const sdkBody={experiment_ids:['a','b'],filter:"tags.region = 'north'",max_results:1};
  const sdkFirst=await (await sdkSearch(token,sdkBody)).json();
  assert.deepEqual(sdkFirst.runs.map(r=>r.info.run_id),['a1']);
  assert.equal((await sdkSearch(otherToken,{...sdkBody,page_token:sdkFirst.next_page_token})).status,400);
  assert.equal((await sdkSearch(token,{...sdkBody,filter:"tags.region = 'south'",page_token:sdkFirst.next_page_token})).status,400);
  assert.equal((await sdkSearch(token,{...sdkBody,order_by:['attributes.start_time ASC'],page_token:sdkFirst.next_page_token})).status,400);
  assert.equal((await sdkSearch(token,{...sdkBody,order_by:['attributes.end_time ASC']})).status,400);
  assert.equal((await sdkSearch(token,{...sdkBody,run_view_type:'ALL',page_token:sdkFirst.next_page_token})).status,400);
  assert.equal((await binding.core.fetch(new Request('http://core.local/internal/browser/runs/search?q=north&tag_key=region&tag_value=north&limit=1&cursor='+encodeURIComponent(cursor),{headers:{authorization:'Bearer '+otherToken}}))).status,400);
  response=await doSearch('q=north&tag_key=region&tag_value=north&limit=1&cursor='+encodeURIComponent(cursor));
  assert.deepEqual((await response.json()).runs.map(r=>r.run_id),['a2']);
  assert.equal((await doSearch('q=north&limit=2&cursor='+encodeURIComponent(cursor))).status,400);
  assert.equal((await doSearch('q=north&tag_key=region&tag_value=north&limit=1&cursor='+encodeURIComponent(cursor.slice(0,-1)+(cursor.endsWith('0')?'1':'0')))).status,400);
  await db.prepare("DELETE FROM permissions WHERE credential_id='a' AND experiment_id='a' AND action='read'").run();
  const afterRevoke=await (await sdkSearch(token,{...sdkBody,page_token:sdkFirst.next_page_token})).json();
  assert.deepEqual(afterRevoke.runs,[]);
  data=await (await doSearch('q=north')).json();assert.equal(data.total,0);assert.deepEqual(data.suggestions,[]);
  data=await (await doSearch('q=north&tag_key=region&tag_value=north&limit=1&cursor='+encodeURIComponent(cursor))).json();
  assert.equal(data.total,0);assert.deepEqual(data.runs,[]);assert.deepEqual(data.suggestions,[]);
  await db.prepare("INSERT INTO permissions VALUES ('a','a','read')").run();
  await db.prepare("INSERT INTO permissions VALUES ('other','b','read')").run();
  // Withdraw a grant after an earlier row is hydrated while the same page
  // is still being assembled for a second experiment.
  await db.prepare("INSERT INTO permissions VALUES ('a','b','read')").run();
  let firstHydrated=false, raceInjected=false;
  const raceDb={prepare(sql){
    const statement=db.prepare(sql);
    return {bind(...args){
      const bound=statement.bind(...args);
      return {
        async first(){return bound.first();},
        async all(){
          if (firstHydrated && !raceInjected && sql.includes('FROM run_params') && args[0]==='b1') {
            raceInjected=true;
            await db.prepare("DELETE FROM permissions WHERE credential_id='a' AND experiment_id='a' AND action='read'").run();
          }
          const result=await bound.all();
          if (sql.includes('FROM run_model_outputs') && args[0]==='a1') firstHydrated=true;
          return result;
        },
        async run(){return bound.run();}
      };
    }};
  }};
  const race=await handleTracking(new Request('http://localhost/api/2.0/mlflow/runs/search',{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({experiment_ids:['a','b'],max_results:10})
  }),raceDb,digest,Math.floor(Date.now()/1000),cursorKey);
  assert.equal(raceInjected,true,'withdrawal must occur after an earlier row was hydrated');
  assert.equal(race.status,403,'a page must not return data whose read grant was withdrawn while assembling it');
  assert.doesNotMatch(await race.text(),/visible|hidden|a1|b1/);
  await db.prepare("DELETE FROM permissions WHERE credential_id='a' AND experiment_id='b' AND action='read'").run();
  await db.prepare("INSERT INTO permissions VALUES ('a','a','read')").run();
  const auth={async fetch(request){
    const login=request.headers.get('x-fixture-session');
    if (login==='expired') return new Response(null,{status:401});
    const bearer=login==='other' ? otherToken : token;
    return new Response(null,{headers:{authorization:'Bearer '+bearer,'x-csrf-token':login+'-csrf-token'}});
  }};
  const uiEnv={AUTH:auth, CORE:{fetch:request=>binding.core.fetch(request)}};
  const browse=(session='main')=>ui.fetch(new Request('http://localhost/runs?q=north',{headers:{'x-fixture-session':session}}),uiEnv);
  const firstUi=await browse(), firstHtml=await firstUi.text();
  assert.equal(firstUi.status,200);assert.match(firstHtml,/visible1/);assert.doesNotMatch(firstHtml,/hidden1/);
  assert.equal(firstUi.headers.get('cache-control'),'private, no-store');
  const secondUi=await browse('other'), secondHtml=await secondUi.text();
  assert.match(secondHtml,/hidden1/);assert.doesNotMatch(secondHtml,/visible1/);
  assert.equal(secondUi.headers.get('cache-control'),'private, no-store');
  const expired=await browse('expired');
  assert.equal(expired.status,401);assert.doesNotMatch(await expired.text(),/visible|hidden|csrf-token/);
  const mutation=(csrf,session='main')=>new Request('http://localhost/runs/tags',{method:'POST',headers:{origin:'http://localhost','x-fixture-session':session,'x-csrf-token':csrf},body:JSON.stringify({run_id:'a1',key:'region',value:'south'})});
  assert.equal((await ui.fetch(mutation('main-csrf-token','expired'),uiEnv)).status,401);
  assert.equal((await ui.fetch(mutation('wrong'),uiEnv)).status,403);
  assert.equal((await db.prepare("SELECT value FROM run_tags WHERE run_id='a1' AND key='region'").first()).value,'north');
  assert.equal((await browse()).status,200);
  assert.equal((await ui.fetch(mutation('main-csrf-token'),uiEnv)).status,200);
  data=await (await doSearch('q=south&tag_key=region&tag_value=south')).json();assert.deepEqual(data.runs.map(r=>r.run_id),['a1']);
  const expectedOrder=[{id:'a1',time:1},{id:'a2',time:1}];
  for (let i=0;i<25;i++) {
    const id='extra'+String(i).padStart(2,'0'), time=i%3;
    await db.prepare('INSERT INTO runs VALUES (?,?,?,?,?)').bind(id,'a','user',time,'extra'+i).run();
    expectedOrder.push({id,time});
  }
  let queries=0;
  const countedDb={prepare(sql){queries++;return db.prepare(sql);}};
  const countedSearch=(pageToken,order)=>handleTracking(new Request('http://localhost/api/2.0/mlflow/runs/search',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({experiment_ids:['a'],max_results:1000,...(order?{order_by:[order]}:{}),...(pageToken?{page_token:pageToken}:{})})}),countedDb,digest,Math.floor(Date.now()/1000),cursorKey);
  for (const ascending of [false,true]) {
    let tokenPage='', observed=[];
    do {
      queries=0;
      const result=await countedSearch(tokenPage,ascending?'attributes.start_time ASC':undefined);
      assert.equal(result.status,200);
      const page=await result.json();
      assert.ok(page.runs.length<=7);assert.ok(queries<=44,'page exceeded fixture query bound');
      observed.push(...page.runs.map(run=>run.info.run_id));tokenPage=page.next_page_token || '';
    } while(tokenPage);
    assert.equal(observed.length,27);assert.equal(new Set(observed).size,27);
    expectedOrder.sort((left,right)=>(ascending?left.time-right.time:right.time-left.time) || left.id.localeCompare(right.id));
    assert.deepEqual(observed,expectedOrder.map(run=>run.id));
  }
  assert.equal((await binding.gateway.fetch(new Request('http://localhost/api/2.0/mlflow/runs/delete',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({run_id:'a2'})}))).status,200);
  for (const [view,expected] of [['ACTIVE_ONLY',[]],['DELETED_ONLY',['a2']],['ALL',['a2']]]) {
    const result=await (await sdkSearch(token,{...sdkBody,filter:"tags.region LIKE 'nor_h'",run_view_type:view,order_by:['attributes.start_time ASC']})).json();
    assert.deepEqual(result.runs.map(r=>r.info.run_id),expected);
  }
  assert.equal((await binding.gateway.fetch(new Request('http://localhost/api/2.0/mlflow/runs/restore',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({run_id:'a2'})}))).status,200);
  const many=spawn(process.env.PYTHON || 'python3',[root+'/tests/t03/sdk-search.py'],{stdio:'inherit',env:{PATH:process.env.PATH,TENJIN_URL:binding.url,TENJIN_MANY:'1',MLFLOW_TRACKING_TOKEN:token,MLFLOW_DISABLE_AGENT_HINT:'1',MLFLOW_HTTP_REQUEST_MAX_RETRIES:'0'}});
  assert.equal(await new Promise((resolve,reject)=>{many.on('error',reject);many.on('exit',resolve);}),0);
  await db.prepare("UPDATE credentials SET revoked=1 WHERE id='a'").run();
  assert.equal((await doSearch('')).status,403);
  console.log('PASS scoped Browser search, counts, suggestions, cursor fencing and CSRF');
} finally {await binding.dispose();}
