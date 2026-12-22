import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {transportPermitService} from '../workers/core/hook-transport-permit.mjs';
import permitWorker from '../workers/core/hook-permit-worker.mjs';

test('private permit is scoped, current and single use per attempt epoch',async()=>{
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec(`CREATE TABLE hook_receipts(delivery_id TEXT PRIMARY KEY,transport_scope TEXT,event_id TEXT,subscription_id TEXT,subscription_revision INTEGER,generation INTEGER,outcome TEXT,transport_epoch INTEGER);
    CREATE TABLE webhook_subscriptions(id TEXT,revision INTEGER,enabled INTEGER);
    INSERT INTO hook_receipts VALUES('delivery','scope','event','sub',1,0,'pending',0);
    INSERT INTO webhook_subscriptions VALUES('sub',1,1);`);
  sqlite.exec(readFileSync(new URL('../workers/core/migrations/0014_hook_send_permits.sql',import.meta.url),'utf8'));
  const db={prepare(sql){return {bind(...args){return {async first(){return sqlite.prepare(sql).get(...args)??null;}}}}}};
  const token='p'.repeat(43); let live=true;
  const service=transportPermitService(db,'scope',token,async(scope,id,epoch)=>live && scope==='scope' && id==='delivery' && epoch===1);
  const post=(body,url='https://tenjin-permit.example.invalid/start')=>service.fetch(new Request(url,{method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify(body)}));
  assert.equal((await post({scope:'other',id:'delivery',epoch:1})).status,400);
  assert.equal((await post({scope:'scope',id:'delivery',epoch:1},'https://external.invalid/start')).status,404);
  assert.equal((await post({scope:'scope',id:'delivery',epoch:1,extra:true})).status,400);
  assert.equal((await service.fetch(new Request('https://tenjin-permit.example.invalid/start',{method:'POST',body:'{}'}))).status,403);
  live=false; assert.equal((await post({scope:'scope',id:'delivery',epoch:1})).status,403); live=true;
  assert.equal((await post({scope:'scope',id:'delivery',epoch:1})).status,204);
  assert.equal((await post({scope:'scope',id:'delivery',epoch:1})).status,403);
  sqlite.exec("INSERT INTO webhook_subscriptions VALUES('sub',2,0)");
  assert.equal((await post({scope:'scope',id:'delivery',epoch:2})).status,403);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM hook_send_permits').get().n,1);
  sqlite.close();
});

test('fixture Worker denies replay, credential reuse, malformed bodies and unconfirmed start',async()=>{
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec(`CREATE TABLE hook_receipts(delivery_id TEXT PRIMARY KEY,transport_scope TEXT,event_id TEXT,subscription_id TEXT,subscription_revision INTEGER,generation INTEGER,outcome TEXT,transport_epoch INTEGER);
    CREATE TABLE webhook_subscriptions(id TEXT,revision INTEGER,enabled INTEGER);
    CREATE TABLE hook_event_snapshots(event_id TEXT,event_type TEXT,payload TEXT,occurred_at TEXT);
    INSERT INTO hook_event_snapshots VALUES('event','registered_model.created','{"name":"model"}','2026-12-01T00:00:00.000Z');
    INSERT INTO hook_receipts VALUES('delivery','scope','event','sub',1,0,'pending',0),('replay','scope','event','sub',1,1,'pending',0);
    INSERT INTO webhook_subscriptions VALUES('sub',1,1);`);
  sqlite.exec(readFileSync(new URL('../workers/core/migrations/0014_hook_send_permits.sql',import.meta.url),'utf8'));
  let checks=0;
  const env={MLFLOW_LOCAL_FIXTURE:'1',MLFLOW_SCOPE:'scope',TENJIN_PERMIT_TOKEN:'p'.repeat(43),TRANSPORT_START_TOKEN:'v'.repeat(43),
    DB:{prepare(sql){return {bind(...args){return {async first(){return sqlite.prepare(sql).get(...args)??null;}}}}}},
    TRANSPORT_START:{async fetch(){checks++;return new Response(null,{status:302});}}};
  const request=(id='delivery',overrides={},padding='')=>permitWorker.fetch(new Request('https://tenjin-permit.example.invalid/start',{
    method:'POST',headers:{authorization:'Bearer '+env.TENJIN_PERMIT_TOKEN},body:padding+JSON.stringify({scope:'scope',id,epoch:1})}),{...env,...overrides});
  try {
    assert.equal((await request('delivery',{MLFLOW_LOCAL_FIXTURE:'0'})).status,404);
    assert.equal((await request('delivery',{TRANSPORT_START_TOKEN:env.TENJIN_PERMIT_TOKEN})).status,503);
    assert.equal((await request('delivery',{},' '.repeat(1024))).status,400);
    assert.equal((await request('replay')).status,403);
    assert.equal(checks,0);
    assert.equal((await request()).status,403);
    assert.equal(checks,1);
    assert.equal((await request('delivery',{TRANSPORT_START:{async fetch(){throw Error('unavailable');}}})).status,503);
    // Exercise the Worker's own deadline. Neither transport unavailability
    // nor a subsequent definitive denial may create a permit for this epoch.
    let timeoutCalls=0,expired=false;
    const stalled={async fetch(_url,{signal}){
      timeoutCalls++;
      return new Promise((resolve,reject)=>{
        const guard=setTimeout(()=>resolve(new Response(null,{status:403})),5000);
        signal.addEventListener('abort',()=>{
          clearTimeout(guard);
          expired=signal.reason?.name==='TimeoutError';
          reject(signal.reason);
        },{once:true});
      });
    }};
    assert.equal((await request('delivery',{TRANSPORT_START:stalled})).status,503);
    assert.equal(expired,true);
    assert.equal(timeoutCalls,1);
    assert.equal(sqlite.prepare('SELECT count(*) n FROM hook_send_permits').get().n,0);
    assert.equal((await request('delivery',{TRANSPORT_START:{async fetch(){return new Response(null,{status:403});}}})).status,403);
    assert.equal(sqlite.prepare('SELECT count(*) n FROM hook_send_permits').get().n,0);
    // A withdrawal committed while the transport verified the epoch must win.
    env.TRANSPORT_START.fetch=async()=>{
      sqlite.exec("INSERT INTO webhook_subscriptions VALUES('sub',2,0)");
      return new Response(null,{status:204});
    };
    assert.equal((await request()).status,403);
    assert.equal(sqlite.prepare('SELECT count(*) n FROM hook_send_permits').get().n,0);
  } finally {sqlite.close();}
});
