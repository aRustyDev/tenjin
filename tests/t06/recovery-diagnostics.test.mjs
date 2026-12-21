import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {recoveryDiagnostics, diagnoseRecovery} from '../../workers/export/recovery-diagnostics.mjs';

function adapter(db) {
  return {prepare(sql) {return {bind(...args) {const stmt=db.prepare(sql); return {
    async first() {return stmt.get(...args) ?? null;},
    async run() {return {meta:{changes:Number(stmt.run(...args).changes)}};},
  };}};}};
}

test('durable fixture control rejects stale writers and preserves explicit pause', async () => {
  const dir=mkdtempSync(join(tmpdir(),'tenjin-control-'));
  const file=join(dir,'control.sqlite');
  let db=new DatabaseSync(file);
  try {
    db.exec("CREATE TABLE fixture_export_controls(job_id TEXT PRIMARY KEY, desired TEXT NOT NULL CHECK(desired IN ('running','paused')), version INTEGER NOT NULL CHECK(version>=0))");
    db.exec(`CREATE TABLE export_jobs(id TEXT PRIMARY KEY,principal TEXT NOT NULL,request_json TEXT NOT NULL);
      CREATE TABLE credentials(id TEXT PRIMARY KEY,digest TEXT,revoked INTEGER,expires_at INTEGER);
      CREATE TABLE permissions(credential_id TEXT,experiment_id TEXT,action TEXT);
      INSERT INTO credentials VALUES ('owner','${'a'.repeat(64)}',0,100);
      INSERT INTO export_jobs VALUES ('synthetic','owner','{"bounds":{"experimentIds":["one"]}}');
      INSERT INTO permissions VALUES ('owner','one','read'),('owner','one','export');`);
    const controls=recoveryDiagnostics(adapter(db));
    assert.equal(await controls.create('synthetic'),true);
    assert.equal(await controls.create('synthetic'),false);
    const original=await controls.get('synthetic');
    assert.equal(await controls.setAuthorized('synthetic',original.version,'paused','a'.repeat(64),1),true);
    assert.equal(await controls.setAuthorized('synthetic',original.version,'running','a'.repeat(64),1),false);
    db.close();
    db=new DatabaseSync(file);
    const reopened=recoveryDiagnostics(adapter(db));
    const paused=await reopened.get('synthetic');
    assert.deepEqual(paused,{desired:'paused',version:1});
    const job={status:'running',claimOwner:'fixture-owner',claimExpires:1};
    assert.equal(diagnoseRecovery({control:paused,job,workflow:{status:'running'},now:2}),'operator-paused');
    assert.equal(await reopened.setAuthorized('synthetic',paused.version,'running','a'.repeat(64),1),true);
    assert.equal(diagnoseRecovery({control:await reopened.get('synthetic'),job,workflow:{status:'running'},now:2}),'running-expired-lease');
    assert.equal(diagnoseRecovery({control:await reopened.get('synthetic'),job:{...job,claimExpires:3},workflow:{status:'running'},now:2}),'running-active-lease');
    for (const claimExpires of [undefined,null,NaN,Infinity,1.5,-1,'1']) {
      assert.equal(diagnoseRecovery({control:await reopened.get('synthetic'),job:{...job,claimExpires},workflow:{status:'running'},now:2}),'unknown-review');
    }
    for (const claimOwner of [undefined,null,'','   ',42]) {
      assert.equal(diagnoseRecovery({control:await reopened.get('synthetic'),job:{...job,claimOwner},workflow:{status:'running'},now:2}),'unknown-review');
    }
    for (const status of [undefined,null,'pending','failed']) {
      assert.equal(diagnoseRecovery({control:await reopened.get('synthetic'),job:{...job,status},workflow:{status:'running'},now:2}),'unknown-review');
    }
    assert.equal(diagnoseRecovery({control:await reopened.get('synthetic'),job,workflow:{status:'paused'},now:2}),'runtime-paused');
    assert.throws(()=>diagnoseRecovery({control:paused,job,workflow:{status:'running'},now:NaN}),/invalid/);
  } finally {db.close(); rmSync(dir,{recursive:true,force:true});}
});
