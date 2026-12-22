// Opt-in local T05 control. Read committed Aethersprite receipts without
// enabling any sender, webhook destination, cloud binding or queue.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import {admit, bindTransport, deliveryId, markDispatched, projectSettlement} from '../../workers/core/hook-state.mjs';

// Current Aethersprite holds every replay. Only opt into the old positive
// control for an explicitly pinned pre-containment checkout. Never select
// the expected contract from the store response.
const contained=process.argv[2]!=='--legacy-replay';
assert.equal(process.argv.length,contained ? 2 : 3);
const {TENJIN_R2_LIVE,AETHERSPRITE_REPO,LOCAL_POSTGRES_URL}=process.env;
if(TENJIN_R2_LIVE!=='0' || !AETHERSPRITE_REPO || !LOCAL_POSTGRES_URL) throw Error('local fixture inputs required');
const target=new URL(LOCAL_POSTGRES_URL);
if(target.protocol!=='postgresql:' || target.hostname!=='127.0.0.1' || !target.port ||
    target.pathname!=='/fixture' || target.search || target.hash) throw Error('disposable loopback database required');
const dir=resolve(AETHERSPRITE_REPO,'experiments/outbound-hosted');
const pg=createRequire(resolve(dir,'package.json'))('pg');
const {mlflowStore}=await import(pathToFileURL(resolve(dir,'mlflow-store.mjs')));
const client=new pg.Client({connectionString:LOCAL_POSTGRES_URL,connectionTimeoutMillis:5000,statement_timeout:5000});
const schema='fixture_'+randomUUID().replaceAll('-','');
const sqlite=new DatabaseSync(':memory:');
const db={prepare(sql){return {bind(...args){return {
  async run(){return sqlite.prepare(sql).run(...args);},
  async first(){return sqlite.prepare(sql).get(...args) ?? null;},
};}};}};
let created=false;
try {
  for(const file of ['schema','tracking','artifacts','registry','migrations/0004_local_transactions',
    'migrations/0007_hook_receipts','migrations/0011_hook_transport_projection']){
    sqlite.exec(readFileSync(new URL('../../workers/core/'+file+'.sql',import.meta.url),'utf8'));
  }
  sqlite.exec(`INSERT INTO webhook_subscriptions VALUES ('a',1,'registered_model.created',1),('b',1,'registered_model.created',1);
    INSERT INTO registered_models(name,created_at,actor_id) VALUES ('model',1,'fixture')`);
  const event=sqlite.prepare('SELECT event_id FROM hook_event_snapshots').get().event_id;
  await client.connect();
  await client.query('CREATE SCHEMA '+schema);
  created=true;
  await client.query('SET search_path TO '+schema);
  await client.query(readFileSync(resolve(dir,'mlflow-store.sql'),'utf8'));
  await client.query("INSERT INTO mlflow_policy(scope,subscriber,revision,enabled,receiver) VALUES ('scope','a',1,true,'https://receiver.invalid/a'),('scope','b',1,true,'https://receiver.invalid/b')");
  const store=mlflowStore(client);
  const local=id=>sqlite.prepare('SELECT * FROM hook_receipts WHERE delivery_id=?').get(id);
  async function project(id,epoch,scope='scope') {
    const {rows}=await client.query(`SELECT d.scope,d.subscriber,d.revision,r.epoch,r.outcome
      FROM mlflow_delivery d JOIN mlflow_attempt_receipt r ON d.id=r.delivery_id
      WHERE d.scope=$1 AND d.id=$2 AND r.epoch=$3`,[scope,id,epoch]);
    if (!rows.length) return false;
    const [r]=rows;
    return projectSettlement(db,r.scope,id,event,r.subscriber,r.revision,0,r.epoch,r.outcome);
  }
  for (const sub of ['a','b']) {
    const {delivery_id:id}=await admit(db,event,sub,1);
    assert.ok(await bindTransport(db,'scope',id,event,sub,1));
    const entry={id,subscriber:sub,revision:1,body:Buffer.from('{}'),timestamp:1,sendBudget:2};
    for(let i=0;i<2;i++) assert.equal((await store.admit('scope',entry)).id,id);
    const first=await store.claim('scope',id,100,110);
    assert.equal(await store.claim('scope',id,101,111),null);
    const firstStart=await store.start('scope',id,first.epoch,102);
    assert.ok(firstStart);
    if (contained) {
      assert.equal(await store.deadLetter('scope',id,first.epoch,102),false);
      assert.ok(await store.authorizeSend('scope',firstStart,102));
      assert.equal(await store.deadLetter('scope',id,first.epoch,102),false);
    }
    assert.equal(await project(id,first.epoch),false);
    assert.ok(await store.settle('scope',id,first.epoch,103,'pending',1,'retryable_http'));
    assert.equal(await project(id,first.epoch,'foreign'),false);
    assert.ok(await project(id,first.epoch));
    const next=await store.claim('scope',id,105,115);
    const nextStart=await store.start('scope',id,next.epoch,106);
    assert.ok(nextStart);
    if (contained) assert.ok(await store.authorizeSend('scope',nextStart,106));
    assert.equal(await store.settle('scope',id,first.epoch,107,'success'),false);
    if(sub==='a') {
      assert.ok(await store.settle('scope',id,next.epoch,108,'success'));
      assert.equal(await store.deadLetter('scope',id,next.epoch,109),false);
    } else {
      if (contained) assert.equal(await store.deadLetter('scope',id,next.epoch,108),false);
      assert.ok(await store.deadLetter('scope',id,next.epoch,contained ? 115 : 108));
    }
    assert.ok(await project(id,next.epoch));
    await markDispatched(db,id);
    assert.equal(await project(id,first.epoch),false);
    assert.ok(await project(id,next.epoch));
    assert.equal(local(id).outcome,sub==='a'?'success':'exhausted');
    assert.equal(local(id).transport_epoch,next.epoch);
    if (sub==='b') {
      await client.query("UPDATE mlflow_policy SET enabled=false WHERE subscriber='b'");
      assert.equal(await store.replay('scope',id,'withdrawn'),null);
      await client.query("UPDATE mlflow_policy SET enabled=true,revision=2 WHERE subscriber='b'");
      if (contained) {
        assert.equal(await store.replay('scope',id,'new'),null);
        assert.equal((await client.query('SELECT * FROM mlflow_replay')).rowCount,0);
        const prepared=await store.replay('scope',id,'new',true);
        assert.ok(prepared && prepared!==id);
        assert.equal(await store.replay('scope',id,'new',true),prepared);
        // Withdraw the consumer policy while transport policy remains
        // enabled. A prepared command must never become dispatchable.
        sqlite.exec("INSERT INTO webhook_subscriptions VALUES ('b',2,'registered_model.created',0)");
        assert.equal(await store.activateReplay('scope',id,'new'),null);
        assert.deepEqual(await store.due('scope',200),[]);
        assert.equal(await store.claim('scope',prepared,200,210),null);
        // Simulate an old active row with an unexpired lease. Even here
        // the replay mapping must prevent a fresh send or attempt receipt.
        const update=await client.query(`UPDATE mlflow_delivery SET active=true,epoch=1,lease_until=210
          WHERE id=$1 AND NOT active AND revision=2`,[prepared]);
        assert.equal(update.rowCount,1);
        assert.equal(await store.start('scope',prepared,1,201),null);
        assert.equal(await store.claim('scope',prepared,211,220),null);
        assert.deepEqual(await store.due('scope',211),[]);
        assert.equal((await client.query('SELECT * FROM mlflow_attempt_start WHERE delivery_id=$1',[prepared])).rowCount,0);
        assert.equal(await project(prepared,1),false);
        assert.equal(local(id).outcome,'exhausted');
        continue;
      }
      const replay=await store.replay('scope',id,'new');
      assert.ok(replay && replay!==id);
      assert.equal(await store.replay('scope',id,'new'),replay);
      // The two repositories still need a durable replay identity mapping.
      assert.notEqual(replay,await deliveryId(event,sub,2,1));
      const claim=await store.claim('scope',replay,200,210);
      assert.equal(claim.revision,2);
      assert.ok(await store.start('scope',replay,claim.epoch,201));
      assert.ok(await store.settle('scope',replay,claim.epoch,202,'success'));
      assert.equal(await project(replay,claim.epoch),false);
      assert.equal(local(id).outcome,'exhausted');
    }
  }
  console.log('PASS committed success and exhaustion, duplicate admission, stale attempt, late dispatch, '+
    (contained ? 'prepared replay contained after withdrawal' : 'replay isolation'));
} finally {
  sqlite.close();
  try {if(created) await client.query('DROP SCHEMA '+schema+' CASCADE');}
  finally {await client.end();}
}
