import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import gateway from '../../workers/gateway/index.mjs';
import core from '../../workers/core/index.mjs';
import transfer from '../../workers/artifacts/transfer.mjs';
import {claimArtifactPurge} from '../../workers/core/artifacts.mjs';
import {withStoragePair} from './storage-pair.mjs';

test('Registry pins and purge claims exclude each other through the two profiled compositions', async () => {
  await withStoragePair(async (weights,runs)=>{
  const sql=new DatabaseSync(':memory:');
  try {
    sql.exec('PRAGMA foreign_keys=ON');
    for(const f of ['schema.sql','tracking.sql','artifacts.sql','registry.sql','migrations/0004_local_transactions.sql','migrations/0005_lineage.sql','migrations/0006_storage_profiles.sql']) sql.exec(readFileSync(new URL('../../workers/core/'+f,import.meta.url),'utf8'));
    const token='synthetic-local-token-12345', digest=createHash('sha256').update(token).digest('hex');
    sql.prepare('INSERT INTO credentials VALUES (?,?,0,?)').run('fixture',digest,Math.floor(Date.now()/1000)+300);
    sql.exec("INSERT INTO experiments VALUES ('alpha','visible'); INSERT INTO runs VALUES ('run1','alpha','user',1,'fixture'); INSERT INTO permissions VALUES ('fixture','alpha','read'),('fixture','alpha','upload'),('fixture','alpha','purge'); INSERT INTO logged_models VALUES ('logged','alpha','run1','fixture','model',0)");
    for(const name of ['modelpin','modelpurge','runpin','runpurge']) for(const action of ['read','write']) sql.prepare('INSERT INTO model_permissions VALUES (?,?,?)').run('fixture',name,action);
    const DB={prepare(q){return {bind(...args){const stmt=sql.prepare(q);return {async first(){return stmt.get(...args)??null;},async run(){return {meta:{changes:Number(stmt.run(...args).changes)}};},async all(){return {results:stmt.all(...args)}}};}};}};
    const keys=await crypto.subtle.generateKey('Ed25519',true,['sign','verify']);
    const env={DB,PROFILE_ROUTING:'1',GRANT_SIGNING_KEY:keys.privateKey,GRANT_KEY_ID:'fixture',TRANSFER:{fetch:req=>transfer.fetch(req,{GRANT_VERIFY_KEY:keys.publicKey,GRANT_KEY_ID:'fixture',MODEL_WEIGHTS:weights.binding,RUN_ARTIFACTS:runs.binding})}};
    const identity={id:'fixture',digest,role:'purge',experiment:'alpha',run:'run1'};
    const call=(method,path,body)=>gateway.fetch(new Request('http://localhost/api/2.0/'+path,{method,headers:{authorization:'Bearer '+token,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})}),{CORE:{fetch:req=>core.fetch(req,env)}});
    for(const [prefix,profile,store] of [['model','model-weights',weights],['ordinary','run-artifacts',runs]]) {
      for(const order of ['pin','purge']) {
        const directory=prefix+'/'+order, name=(prefix==='model'?'model':'run')+order;
        assert.equal((await call('POST','mlflow/registered-models/create',{name})).status,200);
        const path='experiments/alpha/runs/run1/artifacts/'+directory;
        const create=await call('POST','mlflow-artifacts/mpu/create/'+path,{path:'weights',num_parts:1}); assert.equal(create.status,200);
        const receipt=await create.json(),part=await fetch(receipt.credentials[0].url,{method:'PUT',body:'synthetic'});
        assert.equal((await call('POST','mlflow-artifacts/mpu/complete/'+path,{path:'weights',upload_id:receipt.upload_id,parts:[{part_number:1,etag:part.headers.get('etag')}]})).status,200);
        assert.equal(sql.prepare('SELECT storage_profile FROM artifact_uploads WHERE upload_id=?').get(receipt.upload_id).storage_profile,profile);
        assert.equal(store.objects.size,order==='pin'?1:2);
        const register=()=>call('POST','mlflow/model-versions/create',{name,run_id:'run1',source:'runs:/run1/'+directory});
        if(order==='pin') {
          assert.equal((await register()).status,200);
          assert.equal((await claimArtifactPurge(env,identity,receipt.upload_id)).status,409);
          assert.equal(sql.prepare('SELECT state FROM artifact_uploads WHERE upload_id=?').get(receipt.upload_id).state,'available');
        } else {
          assert.equal((await claimArtifactPurge(env,identity,receipt.upload_id)).status,200);
          assert.equal((await register()).status,409);
          assert.equal(sql.prepare('SELECT count(*) n FROM model_versions WHERE name=?').get(name).n,0);
        }
      }
    }
  } finally {sql.close();}
  });
});
