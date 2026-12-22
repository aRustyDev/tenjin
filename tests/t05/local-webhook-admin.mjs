import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash,createHmac,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import admin from '../../workers/webhooks/local-admin.mjs';
import gateway from '../../workers/gateway/index.mjs';

const {Miniflare} = await import(process.env.MINIFLARE_MODULE ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare');
const root = fileURLToPath(new URL('../..',import.meta.url));
const read = path => readFileSync(root+'/'+path,'utf8');
const DB = {type:'d1',id:'local-hooks'}, key = randomUUID();
const service = worker => ({type:'worker',worker});
const text = value => ({type:'text',value});
const worker = (name,mainModule,env) => ({config:{name,compatibilityDate:'2026-12-06',env,
  manifest:{mainModule,modules:Object.fromEntries([mainModule,'workers/observability.mjs'].map(path => [path,{type:'esm',contents:read(path)}]))}}});
const mf = new Miniflare({host:'127.0.0.1',workers:[
  worker('gateway','workers/gateway/index.mjs',{WEBHOOK_ADMIN:service('admin')}),
  worker('admin','workers/webhooks/local-admin.mjs',{LOCAL_ONLY:text('synthetic'),HOOK_STATE:service('state'),
    TEST_RECEIVER:service('receiver'),TEST_SIGNING_KEY:text(key)}),
  worker('state','workers/core/local-webhook-admin.mjs',{DB,CURSOR_KEY:text(randomUUID())}),
  worker('receiver','tests/t05/local-admin-receiver.mjs',{DB}),
]});
try {
  const db = await mf.getD1Database('DB','state');
  const manifest = JSON.parse(read('scripts/t02-d1/manifest.json'));
  const prototype = JSON.parse(read('scripts/t02-d1/prototype-manifest.json'));
  for (const path of [...manifest.fresh,...manifest.lineage,...prototype.after_lineage]) {
    for (const sql of read(path).replace(/^--.*$/gm,'').match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g) || []) {
      if (sql.trim()) await db.prepare(sql).run();
    }
  }
  await db.prepare('CREATE TABLE local_test_effects(id TEXT PRIMARY KEY,ts TEXT,signature TEXT,body TEXT)').run();
  const tokens = {admin:randomUUID(),reader:randomUUID(),other:randomUUID(),none:randomUUID()};
  for (const [actor,token] of Object.entries(tokens)) {
    await db.prepare('INSERT INTO credentials VALUES (?,?,0,unixepoch()+300)').bind(actor,createHash('sha256').update(token).digest('hex')).run();
    if (actor !== 'none') await db.prepare('INSERT INTO local_webhook_grants VALUES (?,?,1,?,?)')
      .bind(actor,actor === 'other' ? 'neighbor':'tenant',Number(actor !== 'reader'),Number(actor !== 'reader')).run();
  }
  const child = spawn(process.env.PYTHON || 'python3',['-B',root+'/tests/t05/sdk-webhook-admin.py'],{
    stdio:'inherit',env:{PATH:process.env.PATH,TMPDIR:process.env.TMPDIR,TENJIN_URL:(await mf.ready).toString(),
      MLFLOW_TRACKING_TOKEN:tokens.admin,TEST_SIGNING_KEY:key,MLFLOW_DISABLE_AGENT_HINT:'1',MLFLOW_ENABLE_TELEMETRY:'false',
      MLFLOW_HTTP_REQUEST_MAX_RETRIES:'0'},
  });
  assert.equal(await new Promise((resolve,reject) => {child.on('error',reject); child.on('exit',resolve);}),0);
  const effects = async () => (await db.prepare('SELECT * FROM local_test_effects ORDER BY rowid').all()).results;
  const received = await effects();
  assert.equal(received.length,3);
  const oracle = JSON.parse(read('docs/fixtures/p01/webhooks.json')).records[0];
  for (const [i,{id,ts,signature,body}] of received.entries()) {
    const expected = 'v1,'+createHmac('sha256',key).update(id+'.'+ts+'.'+body).digest('base64');
    assert.equal(signature,i===1 ? null : expected);
    if (i<2) assert.equal(body,oracle.body_utf8.replace(JSON.parse(oracle.body_utf8).timestamp,JSON.parse(body).timestamp));
  }
  const configs = (await db.prepare('SELECT * FROM local_webhook_configs').all()).results;
  assert.equal(JSON.stringify(configs).includes(key),false);
  const id = configs.find(c => c.name==='renamed').webhook_id;
  const gatewayWorker = await mf.getWorker('gateway'), state = await mf.getWorker('state');
  const req = (actor,path,method='GET',body) => new Request('http://localhost/api/2.0/mlflow/webhooks'+path,{
    method,headers:{authorization:'Bearer '+tokens[actor],'content-type':'application/json','x-scope':'tenant'},
    body:body && JSON.stringify(body),
  });
  const call = (...args) => gatewayWorker.fetch(req(...args));
  assert.equal((await gateway.fetch(req('admin',''),{})).status,404);
  assert.equal((await call('none','')).status,403);
  assert.equal((await call('reader','/'+id)).status,200);
  assert.equal((await call('reader','/'+id,'PATCH',{name:'changed'})).status,403);
  assert.equal((await call('reader','/'+id+'/test','POST',{})).status,403);
  assert.equal((await call('reader','/'+id,'DELETE')).status,403);
  assert.equal((await call('other','/'+id+'/test','POST',{})).status,404);
  assert.deepEqual((await (await call('other','')).json()).webhooks,[]);
  const extra = await (await call('admin','','POST',{name:'extra',url:'https://receiver.invalid/tenjin-test',
    status:'DISABLED',events:[{entity:'MODEL_VERSION',action:'CREATED'}]})).json();
  assert.equal(extra.webhook.status,'DISABLED');
  const page = await (await call('admin','?max_results=1')).json();
  assert.ok(page.next_page_token);
  const continuation = '?max_results=1&page_token='+encodeURIComponent(page.next_page_token);
  assert.equal((await call('reader',continuation)).status,400);
  assert.equal((await call('admin',continuation+'x')).status,400);
  assert.equal((await call('admin',continuation.replace('results=1','results=2'))).status,400);
  assert.equal((await call('admin','/'+extra.webhook.webhook_id,'DELETE')).status,200);
  const publicConfig = await (await call('admin','/'+id)).text();
  assert.ok(!publicConfig.includes(key) && !publicConfig.includes('key_ref') && !publicConfig.includes('secret'));
  for (const secret of [key,tokens.admin]) {
    for (const field of ['name','description']) {
      const unsafe = {[field]:'embedded '+secret};
      const create = {name:'safe',url:'https://receiver.invalid/tenjin-test',events:[{entity:'REGISTERED_MODEL',action:'CREATED'}]};
      assert.equal((await call('admin','','POST',{...create,...unsafe})).status,400);
      assert.equal((await call('admin','/'+id,'PATCH',unsafe)).status,400);
    }
    assert.ok(!(await (await call('reader','')).text()).includes(secret));
    assert.ok(!JSON.stringify((await db.prepare('SELECT * FROM local_webhook_configs').all()).results).includes(secret));
  }
  for (const patch of [{url:'https://outside.invalid/'},{url:'https://receiver.invalid/tenjin-test?next=unsafe'},
    {secret:'wrong-fixture-key'},{key_ref:'fixture-v1'},{events:[]},{events:[{entity:'PROMPT',action:'CREATED'}]}]) {
    assert.equal((await call('admin','/'+id,'PATCH',patch)).status,400);
  }
  // Inject a change after signing but before the final send decision.
  const attempt = async (alter,receive,signingKey=key) => admin.fetch(req('admin','/'+id+'/test','POST',{}),{
    LOCAL_ONLY:'synthetic',TEST_SIGNING_KEY:signingKey,TEST_RECEIVER:{fetch:receive},
    HOOK_STATE:{async fetch(request) {
      if ((await request.clone().json()).operation==='confirm') await alter();
      return state.fetch(request);
    }},
  });
  let sends = 0;
  const lost = async () => {sends++; throw Error('lost acknowledgment');};
  const ambiguous = await attempt(async () => {},lost);
  assert.equal(ambiguous.status,200);
  assert.equal((await ambiguous.json()).result.success,false);
  let finishReceiver;
  let timedOutEffects = 0;
  const pendingReceiver = new Promise(resolve => { finishReceiver = resolve; });
  try {
    const timedOut = await attempt(async () => {}, async () => {
      timedOutEffects++;
      await pendingReceiver;
      return new Response('late synthetic result');
    });
    assert.equal(timedOut.status,200);
    assert.deepEqual((await timedOut.json()).result,{success:false,error_message:'Webhook test outcome unknown'});
    assert.equal(timedOutEffects,1);
  } finally { finishReceiver(); }
  assert.equal((await attempt(async () => {},lost,'')).status,503);
  assert.equal((await attempt(() => call('admin','/'+id,'PATCH',{name:'new-revision'}),lost)).status,403);
  assert.equal((await attempt(() => db.prepare("UPDATE local_webhook_grants SET can_read=0 WHERE credential_id='admin'").run(),lost)).status,403);
  await db.prepare("UPDATE local_webhook_grants SET can_read=1 WHERE credential_id='admin'").run();
  assert.equal((await attempt(() => db.prepare("UPDATE credentials SET expires_at=0 WHERE id='admin'").run(),lost)).status,403);
  await db.prepare("UPDATE credentials SET expires_at=unixepoch()+300 WHERE id='admin'").run();
  assert.equal((await attempt(() => db.prepare("UPDATE local_webhook_grants SET can_test=0 WHERE credential_id='admin'").run(),lost)).status,403);
  assert.equal(sends,1);
  assert.equal(timedOutEffects,1);
  assert.equal((await effects()).length,3);
  await db.prepare("UPDATE credentials SET revoked=1 WHERE id='admin'").run();
  assert.equal((await call('admin','/'+id)).status,403);
  for (const table of ['webhook_subscriptions','webhook_deliveries','hook_receipts','registry_events']) {
    assert.equal((await db.prepare('SELECT count(*) AS n FROM '+table).first()).n,0);
  }
  console.log('PASS six local routes only, exact signed bytes, scoped denials, stale state, revocation, ambiguous effect and zero delivery rows');
} finally { await mf.dispose(); }
