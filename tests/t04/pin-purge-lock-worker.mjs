import {parentPort, workerData} from 'node:worker_threads';
import {DatabaseSync} from 'node:sqlite';
import gateway from '../../workers/gateway/index.mjs';
import core from '../../workers/core/index.mjs';
import {claimArtifactPurge} from '../../workers/core/artifacts.mjs';
const {path,winner,name,upload,artifact,token,digest}=workerData;
const sqlite=new DatabaseSync(path);
sqlite.exec('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
const db={prepare(sql){return {bind(...args){const stmt=sqlite.prepare(sql);return {
  async first(){return stmt.get(...args)??null}, async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}}, async all(){return {results:stmt.all(...args)}}
}}}}};
try {
  let response;
  if(winner==='pin') {
    const request=new Request('http://localhost/api/2.0/mlflow/model-versions/create',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({name,run_id:'run1',source:'runs:/run1/'+artifact})});
    response=await gateway.fetch(request,{CORE:{fetch:req=>core.fetch(req,{DB:db})}});
  } else response=await claimArtifactPurge({DB:db},{id:'fixture',digest,role:'purge',experiment:'alpha',run:'run1'},upload);
  parentPort.postMessage({type:'held',status:response.status});
  await new Promise(resolve=>parentPort.once('message',resolve));
  sqlite.exec('COMMIT');
  parentPort.postMessage({type:'committed'});
} catch(error) { try {sqlite.exec('ROLLBACK')} catch {} parentPort.postMessage({type:'error',message:String(error)}); }
finally {sqlite.close();parentPort.close();}
