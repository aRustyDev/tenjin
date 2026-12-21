import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {recoveryDiagnostics} from '../../workers/export/recovery-diagnostics.mjs';
import {claimScheduled} from '../../workers/core/export-claims.mjs';

function adapter(db, beforeWrite) {
  return {prepare(sql) {return {bind(...args) {return {
    async first() {beforeWrite?.(); return db.prepare(sql).get(...args) ?? null;},
    async run() {beforeWrite?.();return {meta:{changes:Number(db.prepare(sql).run(...args).changes)}};},
  };}};}};
}
function fixture() {
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE credentials(id TEXT PRIMARY KEY,digest TEXT,revoked INTEGER,expires_at INTEGER);
    CREATE TABLE permissions(credential_id TEXT,experiment_id TEXT,action TEXT);
    CREATE TABLE export_jobs(id TEXT PRIMARY KEY,principal TEXT,request_json TEXT,status TEXT,fence INTEGER,claim_owner TEXT,claim_expires INTEGER);
    CREATE TABLE fixture_export_controls(job_id TEXT PRIMARY KEY,desired TEXT,version INTEGER);
    CREATE TABLE export_abandoned(job_id TEXT);
    CREATE TABLE export_retention(job_id TEXT,abandon_after INTEGER);
    CREATE TRIGGER fixture_pause AFTER UPDATE OF desired ON fixture_export_controls WHEN NEW.desired='paused' AND OLD.desired='running'
      BEGIN UPDATE export_jobs SET fence=fence+1,claim_expires=0 WHERE id=NEW.job_id AND status='running'; END;
    INSERT INTO credentials VALUES ('owner','${'a'.repeat(64)}',0,100);
    INSERT INTO permissions VALUES ('owner','one','read'),('owner','one','export'),('owner','two','read'),('owner','two','export');
    INSERT INTO export_jobs VALUES ('job','owner','{"bounds":{"experimentIds":["one","two"]}}','running',1,'job',5);
    INSERT INTO fixture_export_controls VALUES ('job','running',0);`);
  return db;
}
const mutations=[
  "UPDATE credentials SET revoked=1 WHERE id='owner'",
  "UPDATE credentials SET expires_at=10 WHERE id='owner'",
  "DELETE FROM permissions WHERE experiment_id='two' AND action='read'",
  "DELETE FROM permissions WHERE experiment_id='two' AND action='export'",
  "UPDATE export_jobs SET request_json='{\"bounds\":{\"experimentIds\":[]}}' WHERE id='job'",
];
for (const mutation of mutations) {
  test(`authority withdrawal before CAS is denied without control or fence changes: ${mutation}`,async()=>{
    const db=fixture(); try {
      const before=db.prepare('SELECT status,fence,claim_owner,claim_expires FROM export_jobs').get();
      const controls=recoveryDiagnostics(adapter(db,()=>db.exec(mutation)));
      assert.equal(await controls.setAuthorized('job',0,'paused','a'.repeat(64),10),false);
      assert.deepEqual({...db.prepare('SELECT desired,version FROM fixture_export_controls').get()},{desired:'running',version:0});
      assert.deepEqual(db.prepare('SELECT status,fence,claim_owner,claim_expires FROM export_jobs').get(),before);
    } finally {db.close();}
  });
  test(`authority withdrawal before claim is denied without fence changes: ${mutation}`,async()=>{
    const db=fixture(); try {
      const before=db.prepare('SELECT status,fence,claim_owner,claim_expires FROM export_jobs').get();
      assert.equal(await claimScheduled(adapter(db,()=>db.exec(mutation)),'job','job-recovery-1',10,30,{owner:'job',fence:1,version:0}),null);
      assert.deepEqual(db.prepare('SELECT status,fence,claim_owner,claim_expires FROM export_jobs').get(),before);
      assert.deepEqual({...db.prepare('SELECT desired,version FROM fixture_export_controls').get()},{desired:'running',version:0});
    } finally {db.close();}
  });
}
test('authorized claim succeeds and authorized pause fences the active holder',async()=>{
  const db=fixture();try {
    assert.deepEqual(await claimScheduled(adapter(db),'job','job-recovery-1',10,30,{owner:'job',fence:1,version:0}),{fence:2});
    assert.equal(await recoveryDiagnostics(adapter(db)).setAuthorized('job',0,'paused','a'.repeat(64),10),true);
    assert.deepEqual({...db.prepare('SELECT fence,claim_expires FROM export_jobs').get()},{fence:3,claim_expires:0});
  }finally{db.close();}
});
