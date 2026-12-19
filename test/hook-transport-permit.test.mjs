import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {transportPermitService} from '../workers/core/hook-transport-permit.mjs';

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
