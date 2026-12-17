import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {startBinding} from '../../scripts/t02-d1/binding.mjs';
import {admit,claim,settle,markDispatched,deadLetter} from '../../workers/core/hook-state.mjs';

const harness = await startBinding({mode:'local'});
const db = harness.db;
const execute = async path => {
  const sql = readFileSync(new URL('../../'+path, import.meta.url),'utf8').replace(/^--.*$/gm,'');
  for (const part of sql.match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g) || []) if (part.trim()) await db.prepare(part).run();
};
try {
  for (const path of ['workers/core/schema.sql','workers/core/tracking.sql','workers/core/artifacts.sql',
    'workers/core/registry.sql','workers/core/migrations/0004_local_transactions.sql']) await execute(path);
  await db.prepare("INSERT INTO registry_events VALUES ('historical','registered_model.created','{}')").run();
  await execute('workers/core/migrations/0007_hook_receipts.sql');
  await execute('workers/core/migrations/0011_hook_transport_projection.sql');
  assert.equal(await db.prepare("SELECT * FROM hook_event_snapshots WHERE event_id='historical'").first(),null);
  await db.prepare("INSERT INTO webhook_subscriptions VALUES ('a',1,'registered_model.created',1),('b',1,'registered_model.created',1)").run();
  await db.prepare("INSERT INTO registered_models(name,created_at,actor_id) VALUES ('model',1,'fixture')").run();
  const event = await db.prepare("SELECT e.id,s.occurred_at,s.payload FROM registry_events e JOIN hook_event_snapshots s ON s.event_id=e.id WHERE e.event_type='registered_model.created'").first();
  assert.ok(event.occurred_at && JSON.parse(event.payload).name === 'model');
  for (const [id,type,payload] of [
    ['version-event','model_version.created','{"name":"model","version":"1","run_id":"run"}'],
    ['alias-event','model_version_alias.created','{"name":"model","version":"1","alias":"prod"}'],
  ]) {
    await db.prepare('INSERT INTO registry_events VALUES (?,?,?)').bind(id,type,payload).run();
    const snapshot = await db.prepare('SELECT event_type,payload,occurred_at FROM hook_event_snapshots WHERE event_id=?').bind(id).first();
    assert.equal(snapshot.event_type,type); assert.equal(snapshot.payload,payload); assert.ok(snapshot.occurred_at);
  }
  await assert.rejects(() => db.prepare('UPDATE hook_event_snapshots SET payload=? WHERE event_id=?').bind('{}',event.id).run());
  const a = await admit(db,event.id,'a',1), b = await admit(db,event.id,'b',1);
  assert.ok(a && b && a.delivery_id !== b.delivery_id);
  assert.equal((await admit(db,event.id,'a',1)).delivery_id,a.delivery_id);
  assert.equal(await admit(db,'historical','a',1),null);
  const first = await claim(db,a.delivery_id,100,110);
  assert.equal(first.fence,1);
  assert.equal(await claim(db,a.delivery_id,101,111),null);
  const second = await claim(db,a.delivery_id,110,120);
  assert.equal(second.fence,2);
  assert.equal(await settle(db,a.delivery_id,1,111,'success'),false);
  assert.equal(await settle(db,a.delivery_id,2,111,'success'),true);
  await markDispatched(db,a.delivery_id);
  assert.equal(await deadLetter(db,a.delivery_id,2,112),false);
  assert.deepEqual(await db.prepare('SELECT outcome,dispatch FROM hook_receipts WHERE delivery_id=?').bind(a.delivery_id).first(),{outcome:'success',dispatch:1});
  await db.prepare("INSERT INTO webhook_subscriptions VALUES ('b',2,'registered_model.created',0)").run();
  assert.equal(await claim(db,b.delivery_id,100,110),null);
  await db.prepare("INSERT INTO webhook_subscriptions VALUES ('c',1,'registered_model.created',1)").run();
  await db.prepare("INSERT INTO registered_models(name,created_at,actor_id) VALUES ('second',2,'fixture')").run();
  const secondEvent = await db.prepare("SELECT e.id FROM registry_events e WHERE json_extract(e.payload,'$.name')='second'").first();
  const c = await admit(db,secondEvent.id,'c',1);
  const cFirst = await claim(db,c.delivery_id,200,210);
  assert.equal(await settle(db,c.delivery_id,cFirst.fence,201,'pending'),true);
  assert.equal(await deadLetter(db,c.delivery_id,cFirst.fence,202),false);
  const cSecond = await claim(db,c.delivery_id,202,220);
  assert.equal(await deadLetter(db,c.delivery_id,cFirst.fence,203),false);
  assert.equal(await settle(db,c.delivery_id,cSecond.fence,203,'pending'),true);
  assert.equal(await deadLetter(db,c.delivery_id,cFirst.fence,204),false);
  const cThird = await claim(db,c.delivery_id,204,225);
  assert.equal(await deadLetter(db,c.delivery_id,cThird.fence,205),true);
  assert.equal(await settle(db,c.delivery_id,cThird.fence,206,'success'),false);
  await assert.rejects(()=>deadLetter(db,c.delivery_id),/invalid dead-letter claim/);
  await db.prepare("CREATE TRIGGER test_fail_snapshot BEFORE INSERT ON hook_event_snapshots BEGIN SELECT RAISE(ABORT,'injected'); END").run();
  await assert.rejects(() => db.prepare("INSERT INTO registered_models(name,created_at,actor_id) VALUES ('rollback',1,'fixture')").run());
  assert.equal(await db.prepare("SELECT name FROM registered_models WHERE name='rollback'").first(),null);
  console.log('PASS local D1 snapshot atomicity, historical hold, fenced claims, terminal safety and revision withdrawal');
} finally { await harness.dispose(); }
