// Local scope and search controls across SDK -> Gateway -> Core -> D1.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {startBinding} from '../../scripts/t02-d1/binding.mjs';
import {install, prepareFixture, revoke, verifyRevoked} from '../../scripts/t02-d1/credentials.mjs';
import {registryRequest} from '../../workers/core/registry.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = path => readFileSync(root + '/' + path,'utf8');
const python = process.env.PYTHON || 'python3';
const env = {PATH:process.env.PATH, NO_PROXY:'127.0.0.1', MLFLOW_HTTP_REQUEST_MAX_RETRIES:'0',
  MLFLOW_ENABLE_TELEMETRY:'false', MLFLOW_DISABLE_AGENT_HINT:'1'};
// Never take a target, mode or credential from the caller.
const cursorKey = Array.from(crypto.getRandomValues(new Uint8Array(32)), b=>b.toString(16).padStart(2,'0')).join('');
const binding = await startBinding({mode:'local',cursorKey});
try {
  const {db, gateway, url} = binding;
  const manifest = JSON.parse(read('scripts/t02-d1/manifest.json'));
  for (const path of [...manifest.fresh,...manifest.lineage]) {
    const sql = read(path).replace(/^--.*$/gm,'');
    for (const statement of sql.match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g) || []) {
      if (statement.trim()) await db.prepare(statement).run();
    }
  }
  const fixture = prepareFixture();
  const count = async table => (await db.prepare('SELECT count(*) AS n FROM '+table).first()).n;
  assert.equal(await db.prepare('SELECT count(*) AS n FROM webhook_subscriptions WHERE enabled=1').first('n'),0);
  // Reject the last insert. No earlier step of grant installation may survive.
  await db.prepare("CREATE TRIGGER fail_write_grant BEFORE INSERT ON model_permissions WHEN NEW.action='write' BEGIN SELECT RAISE(ABORT,'fixture'); END").run();
  try {
    await assert.rejects(install(db,fixture), /fixture install failed/);
    for (const table of ['credentials','experiment_creators','model_permissions']) assert.equal(await count(table),0);
  } finally { await db.prepare('DROP TRIGGER fail_write_grant').run(); }
  const name = fixture.model_name;
  const create = async model => gateway.fetch(new Request('http://localhost/api/2.0/mlflow/registered-models/create',{
    method:'POST',headers:{authorization:'Bearer '+fixture.token,'content-type':'application/json'},
    body:JSON.stringify({name:model})}));
  const publicSearch = async (status, expected) => {
    const result = await gateway.fetch(new Request('http://localhost/api/2.0/mlflow/registered-models/search',{
      headers:{authorization:'Bearer '+fixture.token}}));
    assert.equal(result.status,status);
    const body = await result.json();
    if (status === 200) assert.deepEqual(body.registered_models.map(item => item.name),expected);
    else assert.equal(body.error_code,'PERMISSION_DENIED');
  };
  const scopedHits = async () => (await db.prepare(`
    SELECT count(*) AS n FROM registry_search AS f
    JOIN model_permissions AS p ON p.name=f.name AND p.action='read'
    JOIN credentials AS c ON c.id=p.credential_id
    WHERE registry_search MATCH ? AND c.id=? AND c.revoked=0 AND c.expires_at>unixepoch()`)
    .bind('"'+name+'"',fixture.credential_id).first()).n;
  const snapshot = () => Promise.all(['registered_models','registry_search','registry_audit',
    'registry_events','webhook_deliveries'].map(count));
  try {
    await install(db,fixture);
    assert.equal((await create('other')).status,403);
    await db.prepare("CREATE TRIGGER fail_event BEFORE INSERT ON registry_events BEGIN SELECT RAISE(ABORT,'fixture'); END").run();
    try {
      assert.equal((await create(name)).status,503);
      assert.deepEqual(await snapshot(),[0,0,0,0,0]);
    } finally { await db.prepare('DROP TRIGGER fail_event').run(); }
    // Isolated D1 only. Subscriptions contain no destination and this
    // binding has no dispatcher. A late failure must undo the entire batch.
    await db.prepare(`INSERT INTO webhook_subscriptions VALUES
      ('active',1,'registered_model.created',1),
      ('disabled',1,'registered_model.created',1),
      ('disabled',2,'registered_model.created',0),
      ('other',1,'model_version.created',1)`).run();
    await db.prepare(`CREATE TRIGGER fail_delivery AFTER INSERT ON webhook_deliveries
      BEGIN SELECT RAISE(ABORT,'fixture delivery rollback'); END`).run();
    try {
      assert.equal((await create(name)).status,503);
      assert.deepEqual(await snapshot(),[0,0,0,0,0]);
      assert.equal(await scopedHits(),0);
    } finally { await db.prepare('DROP TRIGGER fail_delivery').run(); }
    const child = spawn(python,['-B',root+'/tests/t02-d1/sdk_scoped_search.py'],{
      env,stdio:['pipe','ignore','inherit'],timeout:30000});
    const done = once(child,'close');
    child.stdin.end(JSON.stringify({url,token:fixture.token,name}));
    assert.equal((await done)[0],0,'loopback SDK create and read failed');
    assert.deepEqual(await snapshot(),[1,1,1,1,1]);
    const pending = async () => (await db.prepare(`SELECT d.event_id,subscription_id,subscription_revision,
      state,event_type FROM webhook_deliveries d JOIN registry_events e ON d.event_id=e.id`).all()).results;
    const original = await pending();
    assert.equal(original.length,1);
    const {event_id, ...intent} = original[0];
    assert.ok(event_id);
    assert.deepEqual(intent,{subscription_id:'active',subscription_revision:1,
      state:'pending',event_type:'registered_model.created'});
    await db.prepare("INSERT INTO webhook_subscriptions VALUES ('active',2,'registered_model.created',0)").run();
    const duplicate = await create(name);
    assert.equal(duplicate.status,400);
    assert.equal((await duplicate.json()).error_code,'RESOURCE_ALREADY_EXISTS');
    assert.deepEqual(await snapshot(),[1,1,1,1,1]);
    assert.deepEqual(await pending(),original);
    // Concurrent repeated creates must not duplicate the committed event or
    // replace the delivery's original subscription revision.
    const concurrent = await Promise.all([create(name),create(name),create(name)]);
    assert.deepEqual(concurrent.map(response => response.status),[400,400,400]);
    for (const response of concurrent)
      assert.equal((await response.json()).error_code,'RESOURCE_ALREADY_EXISTS');
    assert.deepEqual(await snapshot(),[1,1,1,1,1]);
    assert.deepEqual(await pending(),original);
    await publicSearch(200,[name]);
    assert.equal(await scopedHits(),1);
    // Losing only the read grant must hide the row even before revocation.
    await db.prepare("DELETE FROM model_permissions WHERE credential_id=? AND action='read'")
      .bind(fixture.credential_id).run();
    assert.equal(await scopedHits(),0);
    await publicSearch(200,[]);
    assert.equal(await count('registry_search'),1);
    assert.equal((await db.prepare('SELECT actor_id FROM registry_audit').first()).actor_id,fixture.credential_id);
  } finally {
    await revoke(db,fixture);
    assert.equal(await verifyRevoked(db,fixture),true);
  }
  assert.equal((await create(name)).status,403);
  assert.equal(await scopedHits(),0);
  await publicSearch(403);
  const unsupported = await gateway.fetch(new Request('http://localhost/api/2.0/mlflow/registered-models/nonexistent', {headers:{authorization:'Bearer '+fixture.token}}));
  assert.equal(unsupported.status,404);
  assert.deepEqual(await snapshot(),[1,1,1,1,1]);
  // A separate principal sees only its grants and cannot reuse another
  // principal's cursor or change the page size attached to it.
  const token2 = 'another-local-fixture-token';
  const digest2 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token2))),b=>b.toString(16).padStart(2,'0')).join('');
  await db.prepare("INSERT INTO credentials VALUES ('second',?,0,unixepoch()+300)").bind(digest2).run();
  const token3 = 'third-local-fixture-token';
  const digest3 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token3))),b=>b.toString(16).padStart(2,'0')).join('');
  await db.prepare("INSERT INTO credentials VALUES ('third',?,0,unixepoch()+300)").bind(digest3).run();
  for (const model of ['page-a','page-b']) {
    await db.prepare('INSERT INTO registered_models(name,created_at,actor_id) VALUES (?,1,?)').bind(model,'second').run();
    await db.prepare("INSERT INTO model_permissions VALUES ('second',?,'read')").bind(model).run();
  }
  const search = (token, query) => gateway.fetch(new Request('http://localhost/api/2.0/mlflow/registered-models/search?'+query,{headers:{authorization:'Bearer '+token}}));
  const first = await (await search(token2,'max_results=1')).json();
  assert.deepEqual(first.registered_models.map(m=>m.name),['page-a']);
  assert.ok(first.next_page_token);
  const query = 'max_results=1&page_token='+encodeURIComponent(first.next_page_token);
  assert.deepEqual((await (await search(token2,query)).json()).registered_models.map(m=>m.name),['page-b']);
  assert.equal((await search(token3,query)).status,400);
  assert.equal((await search(token2,'max_results=2&page_token='+encodeURIComponent(first.next_page_token))).status,400);
  const [encoded, signature] = first.next_page_token.split('.');
  const changed = btoa(JSON.stringify({after:'page-z',limit:1,filter:''}))+'.'+signature;
  assert.equal((await search(token2,'max_results=1&page_token='+encodeURIComponent(changed))).status,400);
  const attackerKey = await crypto.subtle.importKey('raw',new TextEncoder().encode(digest2),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const forgedBytes = await crypto.subtle.sign('HMAC',attackerKey,new TextEncoder().encode(encoded+'.'+digest2));
  const forged = encoded+'.'+Array.from(new Uint8Array(forgedBytes),b=>b.toString(16).padStart(2,'0')).join('');
  assert.equal((await search(token2,'max_results=1&page_token='+encodeURIComponent(forged))).status,400);
  const noKey = await registryRequest(new Request('http://localhost/api/2.0/mlflow/registered-models/search'),db,digest2);
  assert.equal(noKey.status,503);
  await db.prepare("DELETE FROM model_permissions WHERE credential_id='second' AND name='page-b'").run();
  assert.deepEqual((await (await search(token2,query)).json()).registered_models,[]);
  assert.equal((await search(token2,'filter=unsupported')).status,400);
  console.log('PASS atomic grants, denied neighbor, event and delivery rollback, SDK recovery, scoped FTS and public search, revocation and one unsent pending row');
} finally { await binding.dispose(); }
