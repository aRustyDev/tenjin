import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {admit,bindTransport,projectSettlement,markDispatched,claim,settle,deadLetter} from '../../workers/core/hook-state.mjs';

const sqlite = new DatabaseSync(':memory:');
const db = {prepare(sql) { return {bind(...args) { return {
  async run() { return sqlite.prepare(sql).run(...args); },
  async first() { return sqlite.prepare(sql).get(...args) ?? null; },
}; }}; }};
for (const file of ['schema.sql','tracking.sql','artifacts.sql','registry.sql','migrations/0004_local_transactions.sql','migrations/0007_hook_receipts.sql','migrations/0011_hook_transport_projection.sql'])
  sqlite.exec(readFileSync(new URL('../../workers/core/'+file, import.meta.url),'utf8'));
sqlite.exec("INSERT INTO webhook_subscriptions VALUES ('a',1,'registered_model.created',1),('b',1,'registered_model.created',1); INSERT INTO registered_models(name,created_at,actor_id) VALUES ('fixture',1,'fixture');");
const event = sqlite.prepare('SELECT id FROM registry_events').get().id;
const a = await admit(db,event,'a',1), b = await admit(db,event,'b',1);
const active = await claim(db,b.delivery_id,100,110);
assert.equal(await bindTransport(db,'scope',b.delivery_id,event,'b',1),false);
assert.equal(await settle(db,b.delivery_id,active.fence,101,'pending'),true);
assert.equal(await bindTransport(db,'scope',b.delivery_id,event,'b',1),false);
// A previously claimed receipt stays under local authority even after release.
sqlite.exec("INSERT INTO webhook_subscriptions VALUES ('c',1,'registered_model.created',1); INSERT INTO registered_models(name,created_at,actor_id) VALUES ('other',2,'fixture');");
const event2 = sqlite.prepare("SELECT id FROM registry_events WHERE json_extract(payload,'$.name')='other'").get().id;
const c = await admit(db,event2,'c',1);
assert.equal(await bindTransport(db,'scope',a.delivery_id,event,'a',1),true);
assert.equal(await bindTransport(db,'other',a.delivery_id,event,'a',1),false);
assert.equal(await bindTransport(db,'scope',c.delivery_id,event2,'c',1),true);
assert.equal(await claim(db,a.delivery_id,100,110),null);
assert.equal(await settle(db,a.delivery_id,1,101,'success'),false);
assert.equal(await deadLetter(db,a.delivery_id,1,101),false);
const project = (id,sub,epoch,outcome,scope='scope',ev=event,rev=1,gen=0) => projectSettlement(db,scope,id,ev,sub,rev,gen,epoch,outcome);
for (const args of [[a.delivery_id,'a',1,'success','other'],[a.delivery_id,'b',1,'success'],[a.delivery_id,'a',1,'success','scope','wrong'],[a.delivery_id,'a',1,'success','scope',event,2],[a.delivery_id,'a',1,'success','scope',event,1,1]]) assert.equal(await project(...args),false);
assert.equal(await project(a.delivery_id,'a',2,'pending'),true);
assert.equal(await project(a.delivery_id,'a',1,'success'),false);
await markDispatched(db,a.delivery_id);
assert.equal(await project(a.delivery_id,'a',3,'success'),true);
await markDispatched(db,a.delivery_id); // A delayed dispatch mark must not erase success.
assert.equal(await project(a.delivery_id,'a',3,'success'),true);
assert.equal(await project(a.delivery_id,'a',4,'exhausted'),false);
assert.equal(await project(a.delivery_id,'a',3,'failed'),false);
assert.deepEqual({...sqlite.prepare('SELECT outcome,dispatch,transport_epoch FROM hook_receipts WHERE delivery_id=?').get(a.delivery_id)}, {outcome:'success',dispatch:1,transport_epoch:3});
assert.equal(await project(c.delivery_id,'c',5,'exhausted','scope',event2),true);
assert.equal(await project(c.delivery_id,'c',4,'success','scope',event2),false);
assert.equal(await project(c.delivery_id,'c',6,'success','scope',event2),false);
assert.equal(await project(c.delivery_id,'c',5,'exhausted','scope',event2),true);
console.log('PASS scoped identity, duplicate receipts, monotonic attempts, late dispatch and terminal DLQ');
sqlite.close();
