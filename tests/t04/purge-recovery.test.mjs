import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import gateway from '../../workers/gateway/index.mjs';
import core from '../../workers/core/index.mjs';
import transfer from '../../workers/artifacts/transfer.mjs';
import r2 from '../../workers/artifacts/r2-storage.mjs';
import { claimArtifactPurge, reconcileArtifactPurge } from '../../workers/core/artifacts.mjs';
import { startStorage } from '../p07/storage.mjs';

test('purge recovers a lost delete response and never deletes a different generation', async () => {
  const storage=await startStorage();
  const keys=await crypto.subtle.generateKey('Ed25519',true,['sign','verify']);
  const sql=new DatabaseSync(':memory:');
  for(const f of ['schema.sql','artifacts.sql']) sql.exec(readFileSync(new URL('../../workers/core/'+f,import.meta.url),'utf8'));
  sql.exec("CREATE TABLE runs(run_id TEXT PRIMARY KEY,experiment_id TEXT NOT NULL)");
  sql.exec(readFileSync(new URL('../../workers/core/registry.sql',import.meta.url),'utf8'));
  sql.exec(readFileSync(new URL('../../workers/core/migrations/0006_storage_profiles.sql',import.meta.url),'utf8'));
  const token='synthetic-local-token-12345', digest=createHash('sha256').update(token).digest('hex');
  sql.prepare('INSERT INTO credentials VALUES (?,?,0,?)').run('fixture',digest,Math.floor(Date.now()/1000)+300);
  sql.exec("INSERT INTO runs VALUES ('run1','alpha'); INSERT INTO permissions VALUES ('fixture','alpha','read'),('fixture','alpha','upload'),('fixture','alpha','purge')");
  const DB={prepare(q){return {bind(...args){const stmt=sql.prepare(q);return {
    async first(){return stmt.get(...args)??null;},async run(){return {meta:{changes:Number(stmt.run(...args).changes)}};},async all(){return {results:stmt.all(...args)}}
  };}};}};
  let loseReply=false, holdReply=false, releaseReply, pendingReply, calls=0;
  const proxy={async fetch(request){
    const action=new URL(request.url).pathname;
    if(action==='/conditional-purge') {
      calls++; const result=await storage.binding.fetch(request);
      if(holdReply) { holdReply=false; await new Promise(resolve=>{releaseReply=resolve; pendingReply();}); }
      if(loseReply){loseReply=false; return new Response(null,{status:503});} return result;
    }
    return storage.binding.fetch(request);
  }};
  const env={DB,GRANT_SIGNING_KEY:keys.privateKey,GRANT_KEY_ID:'fixture',TRANSFER:{fetch:req=>transfer.fetch(req,{GRANT_VERIFY_KEY:keys.publicKey,GRANT_KEY_ID:'fixture',STORAGE:proxy})}};
  const identity={id:'fixture',digest,role:'purge',experiment:'alpha',run:'run1'};
  const call=(method,path,body)=>gateway.fetch(new Request('http://localhost'+path,{method,headers:{authorization:'Bearer '+token,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})}),{CORE:{fetch:req=>core.fetch(req,env)}});
  const root='/api/2.0/mlflow-artifacts/', path='experiments/alpha/runs/run1/artifacts/model';
  async function upload(name){
    const created=await call('POST',root+'mpu/create/'+path,{path:name,num_parts:1}); assert.equal(created.status,200);
    const receipt=await created.json(); const part=await fetch(receipt.credentials[0].url,{method:'PUT',body:'fixture '+name});
    assert.equal((await call('POST',root+'mpu/complete/'+path,{path:name,upload_id:receipt.upload_id,parts:[{part_number:1,etag:part.headers.get('etag')}]})).status,200);
    return receipt.upload_id;
  }
  try {
    const deleted=await upload('deleted');
    assert.equal((await claimArtifactPurge(env,{...identity,role:'upload'},deleted)).status,403);
    assert.equal((await claimArtifactPurge(env,identity,deleted)).status,200);
    loseReply=true;
    assert.equal((await reconcileArtifactPurge(env,identity,deleted)).status,503);
    assert.equal(sql.prepare('SELECT state FROM artifact_uploads WHERE upload_id=?').get(deleted).state,'purge-claimed');
    assert.equal((await reconcileArtifactPurge(env,identity,deleted)).status,409);
    sql.prepare('UPDATE artifact_uploads SET claim_expires_at=0 WHERE upload_id=?').run(deleted);
    assert.deepEqual(await (await reconcileArtifactPurge(env,identity,deleted)).json(),{state:'purged'});
    assert.deepEqual(await (await reconcileArtifactPurge(env,identity,deleted)).json(),{state:'purged'});
    assert.equal(calls,2); assert.equal(storage.objects.size,0);
    const stale=await upload('stale');
    assert.equal((await claimArtifactPurge(env,identity,stale)).status,200);
    holdReply=true;
    const waiting=new Promise(resolve=>{pendingReply=resolve;});
    const oldAttempt=reconcileArtifactPurge(env,identity,stale);
    await waiting;
    sql.prepare('UPDATE artifact_uploads SET claim_expires_at=0 WHERE upload_id=?').run(stale);
    assert.equal((await reconcileArtifactPurge(env,identity,stale)).status,200);
    releaseReply();
    assert.equal((await oldAttempt).status,503);
    assert.equal(sql.prepare('SELECT state FROM artifact_uploads WHERE upload_id=?').get(stale).state,'purged');
    assert.equal(storage.objects.size,0);
    const foreign=await upload('foreign');
    const row=sql.prepare('SELECT * FROM artifact_uploads WHERE upload_id=?').get(foreign);
    storage.replaceWriteId(row.object_key,'unexpected-generation');
    assert.equal((await claimArtifactPurge(env,identity,foreign)).status,200);
    assert.equal((await reconcileArtifactPurge(env,identity,foreign)).status,503);
    assert.equal(sql.prepare('SELECT state FROM artifact_uploads WHERE upload_id=?').get(foreign).state,'purge-claimed');
    assert.equal(storage.objects.size,1);
    sql.exec("DELETE FROM permissions WHERE action='purge'");
    assert.equal((await reconcileArtifactPurge(env,identity,foreign)).status,403);
  } finally { sql.close(); await storage.close(); }
});

test('live R2 adapter does not offer the unqualified conditional purge', async () => {
  const response=await r2.fetch(new Request('http://storage/conditional-purge',{method:'POST',body:JSON.stringify({key:'generations/fixture',uploadId:'fixture',protocol:'conditional-delete-v1'})}),{
    R2_BUCKET:'fixture',R2_ENDPOINT:'https://example.invalid',R2_ACCESS_KEY_ID:'fixture',R2_SECRET_ACCESS_KEY:'fixture'
  });
  assert.equal(response.status,404);
});

test('purging newest generation never resurfaces older data and preserves existing version pins', async () => {
  const storage=await startStorage();
  const keys=await crypto.subtle.generateKey('Ed25519',true,['sign','verify']);
  const sql=new DatabaseSync(':memory:');
  for(const f of ['schema.sql','artifacts.sql']) sql.exec(readFileSync(new URL('../../workers/core/'+f,import.meta.url),'utf8'));
  sql.exec("CREATE TABLE runs(run_id TEXT PRIMARY KEY,experiment_id TEXT NOT NULL)");
  sql.exec(readFileSync(new URL('../../workers/core/registry.sql',import.meta.url),'utf8'));
  sql.exec(readFileSync(new URL('../../workers/core/migrations/0006_storage_profiles.sql',import.meta.url),'utf8'));
  const token='synthetic-local-token-12345', digest=createHash('sha256').update(token).digest('hex');
  sql.prepare('INSERT INTO credentials VALUES (?,?,0,?)').run('fixture',digest,Math.floor(Date.now()/1000)+300);
  sql.exec("INSERT INTO runs VALUES ('run1','alpha'); INSERT INTO permissions VALUES ('fixture','alpha','read'),('fixture','alpha','upload'),('fixture','alpha','purge')");
  const DB={prepare(q){return {bind(...args){const stmt=sql.prepare(q);return {
    async first(){return stmt.get(...args)??null;},async run(){return {meta:{changes:Number(stmt.run(...args).changes)}};},async all(){return {results:stmt.all(...args)}}
  };}};}};
  let loseReply=false, holdReply=false, releaseReply, pendingReply, calls=0;
  const proxy={async fetch(request){
    const action=new URL(request.url).pathname;
    if(action==='/conditional-purge') {
      calls++; const result=await storage.binding.fetch(request);
      if(holdReply) { holdReply=false; await new Promise(resolve=>{releaseReply=resolve; pendingReply();}); }
      if(loseReply){loseReply=false; return new Response(null,{status:503});} return result;
    }
    return storage.binding.fetch(request);
  }};
  const env={DB,GRANT_SIGNING_KEY:keys.privateKey,GRANT_KEY_ID:'fixture',TRANSFER:{fetch:req=>transfer.fetch(req,{GRANT_VERIFY_KEY:keys.publicKey,GRANT_KEY_ID:'fixture',STORAGE:proxy})}};
  const identity={id:'fixture',digest,role:'purge',experiment:'alpha',run:'run1'};
  const call=(method,path,body)=>gateway.fetch(new Request('http://localhost'+path,{method,headers:{authorization:'Bearer '+token,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})}),{CORE:{fetch:req=>core.fetch(req,env)}});
  const root='/api/2.0/mlflow-artifacts/', path='experiments/alpha/runs/run1/artifacts/model';
  async function upload(name){
    const created=await call('POST',root+'mpu/create/'+path,{path:name,num_parts:1}); assert.equal(created.status,200);
    const receipt=await created.json(); const part=await fetch(receipt.credentials[0].url,{method:'PUT',body:'fixture '+name});
    assert.equal((await call('POST',root+'mpu/complete/'+path,{path:name,upload_id:receipt.upload_id,parts:[{part_number:1,etag:part.headers.get('etag')}]})).status,200);
    return receipt.upload_id;
  }
  try {
    const old=await upload('weights');
    sql.exec("INSERT INTO registered_models(name,created_at) VALUES ('model',0); INSERT INTO model_permissions VALUES ('fixture','model','read'); INSERT INTO model_versions(name,version,run_id,source,directory,created_at) VALUES ('model',1,'run1','runs:/run1/model','model',0)");
    const pending=await (await call('POST',root+'mpu/create/'+path,{path:'weights',num_parts:1})).json();
    assert.equal((await call('GET',root+'presigned/'+path+'/weights')).status,200);
    assert.equal((await call('POST',root+'mpu/abort/'+path,{path:'weights',upload_id:pending.upload_id})).status,200);
    const current=await upload('weights');
    const download=()=>call('GET',root+'presigned/'+path+'/weights');
    const list=()=>call('GET',root+'artifacts?path='+encodeURIComponent(path));
    const pinned=()=>call('GET',root+'presigned/registry/model/1/weights');
    assert.equal((await fetch((await (await download()).json()).url)).status,200);
    assert.equal((await (await list()).json()).files.length,1);
    assert.equal((await claimArtifactPurge(env,identity,old)).status,409);
    assert.equal((await claimArtifactPurge(env,identity,current)).status,200);
    assert.equal((await download()).status,404);
    assert.deepEqual((await (await list()).json()).files,[]);
    assert.equal((await pinned()).status,200);
    assert.throws(()=>sql.exec("INSERT INTO model_versions(name,version,run_id,source,directory,created_at) VALUES ('model',2,'run1','runs:/run1/model','model',0)"),/source purge pending/);
    assert.equal((await reconcileArtifactPurge(env,identity,current)).status,200);
    assert.equal((await download()).status,404);
    assert.deepEqual((await (await list()).json()).files,[]);
    assert.equal((await pinned()).status,200);
    assert.throws(()=>sql.exec("INSERT INTO model_versions(name,version,run_id,source,directory,created_at) VALUES ('model',2,'run1','runs:/run1/model','model',0)"),/empty model source/);
    const replacement=await upload('weights');
    assert.notEqual(replacement,current);
    assert.equal((await download()).status,200);
    assert.equal((await pinned()).status,200);
  } finally { sql.close(); await storage.close(); }
});
