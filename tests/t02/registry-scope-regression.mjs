import {startBinding} from '../../scripts/t02-d1/binding.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID, createHash} from 'node:crypto';

const binding=await startBinding({mode:'local',cursorKey:'ca'.repeat(32)});
const {db,gateway}=binding;
const exec=(sql,...params)=>db.prepare(sql).bind(...params).run();
const rows=async(sql,...params)=>(await db.prepare(sql).bind(...params).all()).results;
const scalar=(sql,...params)=>db.prepare(sql).bind(...params).first('n');
const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
const actors={owner:randomUUID(),partial:randomUUID(),observer:randomUUID()};
async function call(actor,method,path,body,expected){
 const response=await gateway.fetch(new Request('http://localhost/api/2.0/mlflow/'+path,{
  method,headers:{authorization:'Bearer '+actors[actor],'content-type':'application/json'},body:JSON.stringify(body)}));
 const result=await response.json();
 if (expected !== undefined) assert.equal(response.status,expected,method+' '+path.split('?')[0]+' '+result.error_code);
 return {status:response.status,result};
}
const tables=['registered_models','model_versions','model_aliases','model_version_files','registry_search',
 'registry_version_floor','registry_audit','registry_events','hook_event_snapshots','registry_command','webhook_deliveries'];
async function snapshot(){
 const s={};
 for (const table of tables) s[table]=await rows('SELECT * FROM '+table+' ORDER BY rowid');
 return s;
}
const unchanged=async (op)=>{const before=await snapshot();await op();assert.deepEqual(await snapshot(),before);};
try {
 const m=JSON.parse(read('scripts/t02-d1/manifest.json')), p=JSON.parse(read('scripts/t02-d1/prototype-manifest.json'));
 const paths=[...m.fresh,...m.lineage,...p.after_lineage];
 if(!paths.some(p=>p.includes('0017_registry_routes.sql'))) paths.push('workers/core/migrations/0017_registry_routes.sql');
 for(const path of paths) {
  for(const sql of read(path).replace(/^\s*--.*$/gm,'').match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g)??[]) if(sql.trim())await exec(sql);
 }
 for(const [a,token] of Object.entries(actors)){
  await exec('INSERT INTO credentials VALUES (?,?,0,unixepoch()+180)',a,createHash('sha256').update(token).digest('hex'));
  for(const n of ['start','finish']) for(const action of ['read','write']) await exec('INSERT INTO model_permissions VALUES (?,?,?)',a,n,action);
 }
 for(const x of ['visible','hidden']) {
  await exec('INSERT INTO experiments VALUES (?,?)',x,x);
  await exec('INSERT INTO runs VALUES (?,?,?,1,?)',x,x,'synthetic',x);
  await exec("INSERT INTO artifact_uploads(upload_id,experiment_id,run_id,path,object_key,num_parts,state) VALUES (?,?,?,'root/file',?,1,'available')",x,x,x,x);
  await exec("INSERT INTO permissions VALUES ('owner',?,'read')",x);
  await exec("INSERT INTO permissions VALUES ('observer',?,'read')",x);
 }
 await exec("INSERT INTO permissions VALUES ('partial','visible','read')");
 const create=n=>call('owner','POST','registered-models/create',{name:n},200);
 const version=(n,r)=>call('owner','POST','model-versions/create',{name:n,run_id:r,source:'runs:/'+r+'/root'},200);
 const rename=(actor,code)=>call(actor,'POST','registered-models/rename',{name:'start',new_name:'finish'},code);
 const drop=(actor,n,code)=>call(actor,'DELETE','registered-models/delete',{name:n},code);
 const alias=(actor,v,code)=>call(actor,'POST','registered-models/alias',{name:'start',version:v,alias:'approved'},code);
 await create('start');await version('start','hidden');await version('start','visible');await alias('owner','1',200);
 await unchanged(()=>rename('partial',404));
 await unchanged(()=>drop('partial','start',404));
 await unchanged(()=>call('partial','DELETE','registered-models/alias',{name:'start',alias:'approved'},404));
 await unchanged(()=>call('partial','DELETE','model-versions/delete',{name:'start',version:'1'},404));
 await unchanged(()=>call('partial','PATCH','model-versions/update',{name:'start',version:'1',description:'denied'},404));
 const visible=(await call('partial','GET','model-versions/search',undefined,200)).result.model_versions;
 assert.deepEqual(visible.map(v=>v.version),['2']);
 await exec("DELETE FROM model_permissions WHERE credential_id='observer' AND name='finish' AND action='read'");
 await unchanged(()=>rename('observer',403));
 await exec("DELETE FROM model_permissions WHERE credential_id='observer' AND name='start' AND action='read'");
 await unchanged(()=>call('observer','PATCH','registered-models/update',{name:'start',description:'denied'},403));
 await unchanged(()=>call('observer','PATCH','model-versions/update',{name:'start',version:'1',description:'denied'},403));
 await exec("UPDATE credentials SET expires_at=0 WHERE id='observer'");
 await unchanged(()=>drop('observer','start',403));
 console.log('PASS mixed visible and hidden source versions, rename scope, delete scope, write-only updates and expiry left all state unchanged');
 const oldAliasBefore=await snapshot();
 const moved=await alias('partial','2');
 const oldAliasAfter=await snapshot();
 console.log('Previous target not readable: retarget status',moved.status,'state changed',JSON.stringify(oldAliasBefore)!==JSON.stringify(oldAliasAfter));
 assert.equal(moved.status,404);assert.deepEqual(oldAliasAfter,oldAliasBefore);
 await exec("INSERT INTO permissions VALUES ('partial','hidden','read')");
 await alias('partial','2',200);
 await alias('owner','1',200);
 await exec("CREATE TRIGGER inject BEFORE INSERT ON registry_audit BEGIN SELECT RAISE(ABORT,'injected audit fault'); END");
 await unchanged(()=>rename('owner',503));
 await unchanged(()=>drop('owner','start',503));
 await unchanged(()=>call('owner','DELETE','model-versions/delete',{name:'start',version:'1'},503));
 await exec('DROP TRIGGER inject');
 // Fail after the alias deletion, audit, event and immutable snapshot have
 // been attempted. Recheck source access when the caller retries.
 const removeAlias=(actor,code)=>call(actor,'DELETE','registered-models/alias',{name:'start',alias:'approved'},code);
 const events=()=>scalar("SELECT count(*) n FROM hook_event_snapshots WHERE event_type='model_version_alias.deleted'");
 const initialEvents=await events();
 await exec(`CREATE TRIGGER reject_snapshot AFTER INSERT ON hook_event_snapshots
   WHEN NEW.event_type='model_version_alias.deleted' BEGIN SELECT RAISE(ABORT,'synthetic snapshot fault'); END`);
 try { await unchanged(()=>removeAlias('partial',503)); }
 finally { await exec('DROP TRIGGER reject_snapshot'); }
 await exec("DELETE FROM permissions WHERE credential_id='partial' AND experiment_id='hidden'");
 await unchanged(()=>removeAlias('partial',404));
 await exec("INSERT INTO permissions VALUES ('partial','hidden','read')");
 await removeAlias('partial',200);
 assert.equal(await events(),initialEvents+1);
 assert.equal(await scalar("SELECT count(*) n FROM model_aliases WHERE alias='approved'"),0);
 assert.equal(await scalar("SELECT count(*) n FROM webhook_deliveries"),0);
 await alias('owner','1',200);
 console.log('PASS alias snapshot fault rolled back, withdrawal denied retry, restored grant committed one event and no delivery');
 await rename('owner',200);
 assert.equal(await scalar("SELECT count(*) n FROM registry_search WHERE name='finish' AND aliases='approved'"),1);
 assert.equal(await scalar("SELECT count(*) n FROM model_version_files WHERE name='finish'"),2);
 assert.equal(await scalar("SELECT count(*) n FROM model_aliases WHERE name='finish' AND alias='approved' AND version=1"),1);
 assert.equal(await scalar("SELECT count(*) n FROM model_versions WHERE name='start'"),0);
 await create('start');
 assert.equal((await version('start','visible')).result.model_version.version,'3');
 await drop('owner','finish',200);
 await create('finish');
 assert.equal((await version('finish','visible')).result.model_version.version,'3');
 assert.equal(await scalar('SELECT count(*) n FROM registry_command'),0);
 assert.equal(await scalar('SELECT count(*) n FROM webhook_deliveries'),0);
 assert.deepEqual(await rows('PRAGMA foreign_key_check'),[]);
 await exec("UPDATE credentials SET revoked=1");
 await unchanged(()=>drop('owner','finish',403));
 console.log('PASS audit rollback for rename, parent and child delete, stable alias and pins, no numeric reuse, foreign keys, revocation and no deliveries');
} finally {await binding.dispose();}
