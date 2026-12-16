import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { registryRequest } from '../../workers/core/registry.mjs';

test('authorized external references reject query revisions and need no managed pin', async () => {
  const sql = new DatabaseSync(':memory:');
  sql.exec('PRAGMA foreign_keys=ON');
  for (const file of ['schema.sql','tracking.sql','artifacts.sql','registry.sql','migrations/0004_local_transactions.sql','migrations/0005_lineage.sql','migrations/0006_storage_profiles.sql'])
    sql.exec(readFileSync(new URL('../../workers/core/' + file, import.meta.url),'utf8'));
  const expires = Math.floor(Date.now()/1000) + 300;
  sql.prepare('INSERT INTO credentials VALUES (?, ?, 0, ?)').run('alice','digest',expires);
  sql.exec("INSERT INTO experiments VALUES ('e','experiment'); INSERT INTO runs VALUES ('r','e','alice',0,'fixture'); INSERT INTO permissions VALUES ('alice','e','read'); INSERT INTO model_permissions VALUES ('alice','m','read'),('alice','m','write')");
  const db = {prepare(query) { return {bind(...args) { const statement = sql.prepare(query); return {
    async first() { return statement.get(...args) ?? null; },
    async run() { return {meta:{changes:Number(statement.run(...args).changes)}}; },
    async all() { return {results:statement.all(...args)}; },
  }; }}; }};
  const call = (path, body) => registryRequest(new Request('http://core/api/2.0/mlflow/' + path, body ? {method:'POST',body:JSON.stringify(body)} : {}), db,'digest');
  try {
    assert.equal((await call('registered-models/create',{name:'m'})).status,200);
    const sources = [ 's3://bucket/path/model', 'https://acct.blob.core.windows.net/container/model', 'hf://models/owner/model/revision', 'abfss://container@acct.dfs.core.windows.net/model', 'wasbs://container@acct.blob.core.windows.net/model', 'https://huggingface.co/owner/model/resolve/main/file' ];
    for (const source of sources) {
      const response = await call('model-versions/create',{name:'m',run_id:'r',source});
      assert.equal(response.status,200,source);
      const version = (await response.json()).model_version.version;
      const downloaded = await call('model-versions/get-download-uri?name=m&version='+version);
      assert.equal((await downloaded.json()).artifact_uri,source);
    }
    for (const source of ['s3://bucket/path/model?versionId=v123','wasbs://container@acct.blob.core.windows.net/model?versionId=v1','https://huggingface.co/owner/model?revision=main']) {
      const response = await call('model-versions/create',{name:'m',run_id:'r',source});
      assert.equal(response.status,400);
      assert.match((await response.json()).message,/provider revisions/);
    }
    assert.equal(sql.prepare('SELECT count(*) n FROM model_version_files').get().n,0);
    const prior = sql.prepare('SELECT count(*) n FROM model_versions').get().n;
    for (const source of ['https://other.invalid/a','s3://user:secret@bucket/a','s3://bucket/a?token=secret','s3://bucket/a#secret','file:///tmp/file'])
      assert.equal((await call('model-versions/create',{name:'m',run_id:'r',source})).status,400,source);
    assert.equal((await call('model-versions/create',{name:'m',source:'s3://bucket/a'})).status,400);
    sql.exec("DELETE FROM permissions WHERE credential_id='alice' AND action='read'");
    assert.equal((await call('model-versions/create',{name:'m',run_id:'r',source:'s3://bucket/a'})).status,404);
    assert.equal((await call('model-versions/get-download-uri?name=m&version=1')).status,404);
    assert.equal(sql.prepare('SELECT count(*) n FROM model_versions').get().n,prior);
  } finally { sql.close(); }
});

test('pin and purge claims exclude each other in both orders', async () => {
  const { claimArtifactPurge } = await import('../../workers/core/artifacts.mjs');
  const sql = new DatabaseSync(':memory:');
  sql.exec('PRAGMA foreign_keys=ON');
  for (const file of ['schema.sql','tracking.sql','artifacts.sql','registry.sql','migrations/0004_local_transactions.sql','migrations/0005_lineage.sql','migrations/0006_storage_profiles.sql'])
    sql.exec(readFileSync(new URL('../../workers/core/' + file, import.meta.url),'utf8'));
  sql.prepare('INSERT INTO credentials VALUES (?, ?, 0, ?)').run('alice','digest',Math.floor(Date.now()/1000)+300);
  sql.exec("INSERT INTO experiments VALUES ('e','experiment'); INSERT INTO runs VALUES ('r','e','alice',0,'fixture'); INSERT INTO permissions VALUES ('alice','e','purge'); INSERT INTO registered_models(name,created_at,actor_id) VALUES ('m',0,'alice'); INSERT INTO artifact_uploads(upload_id,experiment_id,run_id,path,object_key,num_parts,state) VALUES ('pin','e','r','model/a','key1',1,'available'),('purge','e','r','other/a','key2',1,'available'),('other','e','r','other/b','key3',1,'available')");
  const db = {prepare(query) { return {bind(...args) { const statement = sql.prepare(query); return {
    async first() { return statement.get(...args) ?? null; },
    async run() { return {meta:{changes:Number(statement.run(...args).changes)}}; },
  }; }}; }};
  const identity = {id:'alice',digest:'digest',role:'purge',experiment:'e',run:'r'};
  try {
    sql.exec("INSERT INTO model_versions(name,version,run_id,source,directory,created_at,actor_id) VALUES ('m',1,'r','runs:/r/model','model',0,'alice')");
    assert.equal((await claimArtifactPurge({DB:db},identity,'pin')).status,409);
    assert.equal(sql.prepare("SELECT state FROM artifact_uploads WHERE upload_id='pin'").get().state,'available');
    assert.equal((await claimArtifactPurge({DB:db},identity,'purge')).status,200);
    assert.throws(() => sql.exec("INSERT INTO model_versions(name,version,run_id,source,directory,created_at,actor_id) VALUES ('m',2,'r','runs:/r/other','other',0,'alice')"),/source purge pending/);
    assert.equal(sql.prepare('SELECT count(*) n FROM model_versions').get().n,1);
    assert.equal((await claimArtifactPurge({DB:db},{...identity,digest:'wrong'},'purge')).status,403);
    sql.exec('DROP TABLE artifact_purge_safety');
    assert.equal((await claimArtifactPurge({DB:db},identity,'pin')).status,503);
  } finally { sql.close(); }
});
