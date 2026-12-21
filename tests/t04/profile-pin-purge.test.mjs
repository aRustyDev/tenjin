import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Worker} from 'node:worker_threads';
import {once} from 'node:events';
import {fork} from 'node:child_process';
import gateway from '../../workers/gateway/index.mjs';
import core from '../../workers/core/index.mjs';
import transfer from '../../workers/artifacts/transfer.mjs';
import {claimArtifactPurge} from '../../workers/core/artifacts.mjs';
import {withStoragePair} from './storage-pair.mjs';

// Transfer and the SQLite file outlive the Core process. Stop the first Core
// process after Transfer deletes the exact generation, before it gets a reply.
async function reconcileInProcess(data, transfer, interrupt=false) {
  const child=fork(new URL('./purge-restart-child.mjs',import.meta.url),[],{stdio:['ignore','ignore','inherit','ipc']});
  const exited=once(child,'exit');
  let calls=0;
  let result;
  let failure;
  const kill=()=>child.kill('SIGTERM');
  const timeout=setTimeout(kill,5000);
  child.on('message',message=>{
    Promise.resolve().then(async()=>{
      if (message.type==='result') { result=message.status; return; }
      assert.equal(message.type,'transfer');
      calls++;
      const response=await transfer.fetch(new Request(message.url,{method:'POST',headers:message.headers,body:message.body}));
      if (interrupt) {
        assert.equal(response.status,200);
        assert.equal((await response.json()).state,'deleted');
        kill();
      } else {
        const body=await response.text();
        if (child.connected) child.send({status:response.status,body});
      }
    }).catch(error=>{ failure=error; kill(); });
  });
  try {
    child.send(data);
    const [status,signal]=await exited;
    if (failure) throw failure;
    if (interrupt) {
      assert.equal(signal,'SIGTERM');
      assert.equal(calls,1);
      assert.equal(result,undefined);
    } else {
      assert.equal(status,0);
      assert.ok(Number.isInteger(result));
    }
    return {result,calls};
  } finally {
    clearTimeout(timeout);
    if (child.exitCode===null && child.signalCode===null) kill();
  }
}

test('Registry pins and purge claims exclude each other through the two profiled compositions', async () => {
  await withStoragePair(async (weights,runs)=>{
  const dir=await mkdtemp(join(tmpdir(),'tenjin-profile-race-'));
  const dbPath=join(dir,'fixture.sqlite');
  const sql=new DatabaseSync(dbPath), other=new DatabaseSync(dbPath);
  other.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=100');
  try {
    sql.exec('PRAGMA foreign_keys=ON');
    for(const f of ['schema.sql','tracking.sql','artifacts.sql','registry.sql','migrations/0004_local_transactions.sql','migrations/0005_lineage.sql','migrations/0006_storage_profiles.sql']) sql.exec(readFileSync(new URL('../../workers/core/'+f,import.meta.url),'utf8'));
    const token='synthetic-local-token-12345', digest=createHash('sha256').update(token).digest('hex');
    sql.prepare('INSERT INTO credentials VALUES (?,?,0,?)').run('fixture',digest,Math.floor(Date.now()/1000)+300);
    sql.exec("INSERT INTO experiments VALUES ('alpha','visible'); INSERT INTO runs VALUES ('run1','alpha','user',1,'fixture'); INSERT INTO permissions VALUES ('fixture','alpha','read'),('fixture','alpha','upload'),('fixture','alpha','purge'); INSERT INTO logged_models VALUES ('logged','alpha','run1','fixture','model',0)");
    for(const name of ['modelpin','modelpurge','runpin','runpurge']) for(const action of ['read','write']) sql.prepare('INSERT INTO model_permissions VALUES (?,?,?)').run('fixture',name,action);
    const adapt=conn=>({prepare(q){return {bind(...args){const stmt=conn.prepare(q);return {async first(){return stmt.get(...args)??null;},async run(){return {meta:{changes:Number(stmt.run(...args).changes)}};},async all(){return {results:stmt.all(...args)}}};}};}});
    const DB=adapt(sql);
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
        const original=Buffer.from('synthetic multipart '+prefix+' '+order);
        const receipt=await create.json(),part=await fetch(receipt.credentials[0].url,{method:'PUT',body:original});
        assert.equal(part.status,200);
        assert.equal((await call('POST','mlflow-artifacts/mpu/complete/'+path,{path:'weights',upload_id:receipt.upload_id,parts:[{part_number:1,etag:part.headers.get('etag')}]})).status,200);
        assert.equal(sql.prepare('SELECT storage_profile FROM artifact_uploads WHERE upload_id=?').get(receipt.upload_id).storage_profile,profile);
        assert.equal(store.objects.size,order==='pin'?1:2);
        const row=sql.prepare('SELECT object_key FROM artifact_uploads WHERE upload_id=?').get(receipt.upload_id);
        const objectId=row.object_key.split('/').at(-1);
        const originalDigest=createHash('sha256').update(original).digest('hex');
        const bytesDigest=()=>createHash('sha256').update(store.objects.get(objectId)).digest('hex');
        assert.equal(bytesDigest(),originalDigest);
        const worker=new Worker(new URL('./pin-purge-lock-worker.mjs',import.meta.url),{workerData:{path:dbPath,winner:order,name,upload:receipt.upload_id,artifact:directory,token,digest}});
        try {
          const [held]=await once(worker,'message');
          assert.deepEqual(held,{type:'held',status:200});
          let busy=false;
          const loser=adapt(other);
          const wrapped={prepare(q){const prepared=loser.prepare(q);return {bind(...args){const statement=prepared.bind(...args);return Object.fromEntries(Object.entries(statement).map(([key,fn])=>[key,async()=>{try{return await fn()}catch(error){if(error.code==='ERR_SQLITE_ERROR' && /locked/i.test(error.message)) busy=true;throw error}}]));}}}};
          const invoke=()=>order==='pin'
            ? claimArtifactPurge({DB:wrapped},identity,receipt.upload_id)
            : gateway.fetch(new Request('http://localhost/api/2.0/mlflow/model-versions/create',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({name,run_id:'run1',source:'runs:/run1/'+directory})}),{CORE:{fetch:req=>core.fetch(req,{DB:wrapped})}});
          try { await invoke(); } catch(error) { assert.match(error.message,/locked/i); }
          assert.equal(busy,true,'loser must encounter the held SQLite write lock');
          worker.postMessage('commit');
          const [committed]=await once(worker,'message');
          assert.deepEqual(committed,{type:'committed'});
          assert.equal((await invoke()).status,409);
        } finally { await worker.terminate(); }
        assert.equal(sql.prepare('SELECT state FROM artifact_uploads WHERE upload_id=?').get(receipt.upload_id).state,order==='pin'?'available':'purge-claimed');
        assert.equal(sql.prepare('SELECT count(*) n FROM model_versions WHERE name=?').get(name).n,order==='pin'?1:0);
        assert.equal(sql.prepare('SELECT count(*) n FROM model_version_files WHERE upload_id=?').get(receipt.upload_id).n,order==='pin'?1:0);
        assert.equal(bytesDigest(),originalDigest);
        if (order==='purge') {
          const request={path:dbPath,identity,upload:receipt.upload_id,signingKey:await crypto.subtle.exportKey('jwk',keys.privateKey)};
          const pinned=[...store.objects].filter(([key])=>key!==objectId);
          const neighbor=store===weights ? runs : weights;
          const neighborBefore=[...neighbor.objects];
          await reconcileInProcess(request,env.TRANSFER,true);
          assert.equal(store.objects.has(objectId),false);
          assert.equal(sql.prepare('SELECT state FROM artifact_uploads WHERE upload_id=?').get(receipt.upload_id).state,'purge-claimed');
          assert.deepEqual(await reconcileInProcess(request,env.TRANSFER),{result:409,calls:0});
          sql.prepare('UPDATE artifact_uploads SET claim_expires_at=0 WHERE upload_id=?').run(receipt.upload_id);
          assert.deepEqual(await reconcileInProcess(request,env.TRANSFER),{result:200,calls:1});
          assert.deepEqual(await reconcileInProcess(request,env.TRANSFER),{result:200,calls:0});
          assert.deepEqual([...store.objects],pinned);
          assert.deepEqual([...neighbor.objects],neighborBefore);
          assert.equal(sql.prepare('SELECT state FROM artifact_uploads WHERE upload_id=?').get(receipt.upload_id).state,'purged');
          assert.equal((await call('GET','mlflow-artifacts/presigned/'+path+'/weights')).status,404);
        }
      }
    }
  } finally {other.close();sql.close();await rm(dir,{recursive:true,force:true});}
  });
});
