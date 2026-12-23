import assert from 'node:assert/strict';
import {transportPermitService} from '../../workers/core/hook-transport-permit.mjs';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {admit,bindTransport,permitTransportStart,projectSettlement} from '../../workers/core/hook-state.mjs';
const sqlite=new DatabaseSync(':memory:');
const db={prepare(sql){return {bind(...args){return {async run(){return sqlite.prepare(sql).run(...args)},async first(){return sqlite.prepare(sql).get(...args)??null}}}}}};
for(const file of ['schema.sql','tracking.sql','artifacts.sql','registry.sql','migrations/0004_local_transactions.sql','migrations/0007_hook_receipts.sql','migrations/0011_hook_transport_projection.sql','migrations/0014_hook_send_permits.sql']) sqlite.exec(readFileSync(new URL('../../workers/core/'+file,import.meta.url),'utf8'));
sqlite.exec("INSERT INTO webhook_subscriptions VALUES ('a',1,'registered_model.created',1),('b',1,'registered_model.created',1); INSERT INTO registered_models(name,created_at,actor_id) VALUES ('fixture',1,'fixture')");
const event=sqlite.prepare('SELECT id FROM registry_events').get().id;
const a=await admit(db,event,'a',1),b=await admit(db,event,'b',1);
for(const [row,sub] of [[a,'a'],[b,'b']]) assert.equal(await bindTransport(db,'scope',row.delivery_id,event,sub,1),true);
const permit=(id,sub,epoch,scope='scope',ev=event,revision=1,generation=0)=>permitTransportStart(db,scope,id,ev,sub,revision,generation,epoch);
for(const args of [[a.delivery_id,'a',1,'other'],[a.delivery_id,'b',1],[a.delivery_id,'a',1,'scope','wrong'],[a.delivery_id,'a',1,'scope',event,2],[a.delivery_id,'a',1,'scope',event,1,1]]) assert.equal(await permit(...args),false);
assert.equal(await permit(a.delivery_id,'a',2),true);
assert.equal(await permit(a.delivery_id,'a',2),false);
assert.equal(await permit(a.delivery_id,'a',1),false);
// Failures at the private verifier and changes during its asynchronous
// read must be distinguishable. Neither may produce an extra D1 permit.
const token='p'.repeat(43);
async function verify(epoch,verifyStart) {
  const response=await transportPermitService(db,'scope',token,verifyStart).fetch(
    new Request('https://tenjin-permit.example.invalid/start',{
      method:'POST',headers:{authorization:'Bearer '+token},
      body:JSON.stringify({scope:'scope',epoch,id:b.delivery_id}),
    }));
  assert.equal(await response.text(),'');
  return response.status;
}
const permits=()=>sqlite.prepare('SELECT count(*) n FROM hook_send_permits WHERE delivery_id=?').get(b.delivery_id).n;
assert.equal(await verify(1,async()=>false),403);
assert.equal(await verify(1,async()=>{throw Error('private verifier unavailable');}),503);
assert.equal(permits(),0);
assert.equal(await verify(1,async()=>true),204);
assert.equal(await verify(1,async()=>true),403);
assert.equal(permits(),1);
assert.equal(await verify(2,async()=>{
  sqlite.exec("INSERT INTO webhook_subscriptions VALUES ('b',2,'registered_model.created',0)");
  return true;
}),403);
assert.equal(permits(),1);
console.log(JSON.stringify({event:'permit_recheck',denied:403,unavailable:503,recovered:204,
  duplicate:403,withdrawn:403,permits:permits()}));
sqlite.exec("INSERT INTO webhook_subscriptions VALUES ('a',2,'registered_model.created',0)");
assert.equal(sqlite.prepare('SELECT count(*) n FROM hook_send_permits WHERE delivery_id=?').get(a.delivery_id).n,1);
assert.equal(await permit(a.delivery_id,'a',3),false);
assert.equal(await permit(b.delivery_id,'b',1),false);
assert.equal(await projectSettlement(db,'scope',a.delivery_id,event,'a',1,0,2,'success'),true);
assert.throws(()=>sqlite.exec('DELETE FROM hook_send_permits'),/immutable/);
console.log('PASS permit identity, duplicate and stale epochs, disable ordering, terminal receipt, immutability');
sqlite.close();
