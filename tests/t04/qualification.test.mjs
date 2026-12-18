import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {Worker} from 'node:worker_threads';
import {once} from 'node:events';
import gateway from '../../workers/gateway/index.mjs';
import core from '../../workers/core/index.mjs';
import {claimArtifactPurge} from '../../workers/core/artifacts.mjs';

test('registry pin and purge claim serialize on independent connections', async () => {
  const dir=await mkdtemp(join(tmpdir(),'tenjin-pin-purge-'));
  const db=new DatabaseSync(join(dir,'fixture.sqlite')), other=new DatabaseSync(join(dir,'fixture.sqlite'));
  try {
    db.exec('PRAGMA foreign_keys=ON'); other.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=100');
    for(const f of ['schema.sql','tracking.sql','artifacts.sql','registry.sql','migrations/0004_local_transactions.sql','migrations/0005_lineage.sql','migrations/0006_storage_profiles.sql']) db.exec(readFileSync(new URL('../../workers/core/'+f,import.meta.url),'utf8'));
    const token='synthetic-local-token-12345', digest=createHash('sha256').update(token).digest('hex');
    db.prepare('INSERT INTO credentials VALUES (?,?,0,?)').run('fixture',digest,Math.floor(Date.now()/1000)+300);
    db.exec("INSERT INTO experiments VALUES ('alpha','visible'); INSERT INTO runs VALUES ('run1','alpha','user',1,'fixture'); INSERT INTO permissions VALUES ('fixture','alpha','read'),('fixture','alpha','purge')");
    const adapt=(conn,gate)=>({prepare(sql){return {bind(...args){const stmt=conn.prepare(sql);return {
      async first(){await gate(sql);return stmt.get(...args)??null;},
      async run(){await gate(sql);return {meta:{changes:Number(stmt.run(...args).changes)}};},
      async all(){await gate(sql);return {results:stmt.all(...args)};}
    };}};}});
    for(const winner of ['pin','purge']) {
      const name='model'+winner, upload='upload'+winner, path='artifact'+winner;
      db.prepare('INSERT INTO registered_models(name,created_at,actor_id) VALUES (?,1,?)').run(name,'fixture');
      for(const action of ['read','write']) db.prepare('INSERT INTO model_permissions VALUES (?,?,?)').run('fixture',name,action);
      db.prepare("INSERT INTO artifact_uploads(upload_id,experiment_id,run_id,path,object_key,num_parts,state) VALUES (?,?,?,?,?,1,'available')").run(upload,'alpha','run1',path+'/weights','key'+winner);
      const worker=new Worker(new URL('./pin-purge-lock-worker.mjs',import.meta.url),{workerData:{path:join(dir,'fixture.sqlite'),winner,name,upload,artifact:path,token,digest}});
      try {
        const [held]=await once(worker,'message');
        assert.deepEqual(held,{type:'held',status:200});
        let busy=false;
        const loserDb=adapt(other,async()=>{});
        const wrapped={prepare(sql){const prepared=loserDb.prepare(sql);return {bind(...args){const statement=prepared.bind(...args);return Object.fromEntries(Object.entries(statement).map(([key,fn])=>[key,async()=>{try{return await fn()}catch(error){if(error.code==='ERR_SQLITE_ERROR' && /locked/i.test(error.message)) busy=true;throw error}}]));}}}};
        const invoke=()=>winner==='pin'
          ? claimArtifactPurge({DB:wrapped},{id:'fixture',digest,role:'purge',experiment:'alpha',run:'run1'},upload)
          : gateway.fetch(new Request('http://localhost/api/2.0/mlflow/model-versions/create',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({name,run_id:'run1',source:'runs:/run1/'+path})}),{CORE:{fetch:req=>core.fetch(req,{DB:wrapped})}});
        try { await invoke(); } catch(error) { assert.match(error.message,/locked/i); }
        assert.equal(busy,true,'loser must encounter the held SQLite write lock');
        worker.postMessage('commit');
        const [committed]=await once(worker,'message');
        assert.deepEqual(committed,{type:'committed'});
        assert.equal((await invoke()).status,409);
      } finally { await worker.terminate(); }
      assert.equal(db.prepare('SELECT state FROM artifact_uploads WHERE upload_id=?').get(upload).state,winner==='pin'?'available':'purge-claimed');
      assert.equal(db.prepare('SELECT count(*) AS n FROM model_version_files WHERE upload_id=?').get(upload).n,winner==='pin'?1:0);
    }
  } finally {other.close();db.close();await rm(dir,{recursive:true,force:true});}
});
