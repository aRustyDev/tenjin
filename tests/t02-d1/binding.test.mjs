import {test} from 'node:test';
import assert from 'node:assert/strict';
import {startBinding,validateTarget,identity,assertFaultFixturesAbsent} from '../../scripts/t02-d1/binding.mjs';
const target={account_id:'a'.repeat(32),database_name:'tenjin-t02-qual-fixture',database_id:'11111111-1111-1111-1111-111111111111',webhooks_enabled:false,r2_enabled:false};
const receipt={uuid:target.database_id,name:target.database_name};
test('rejects non-isolated or mismatched targets',()=>{
  validateTarget(target,receipt);
  assert.throws(()=>validateTarget({...target,webhooks_enabled:true},receipt));
  assert.throws(()=>validateTarget({...target,r2_enabled:true},receipt));
  assert.throws(()=>validateTarget(target,{...receipt,uuid:'bad'}));
  assert.throws(()=>validateTarget({...target,extra:true},receipt));
});
test('checks account-scoped API before remote session',async()=>{
  let address;
  const fetcher=async url=>{address=url;return {ok:true,json:async()=>({success:true,result:receipt})}};
  await identity(target,'test-token',fetcher);
  assert.match(address,new RegExp(target.account_id));
  await assert.rejects(()=>identity(target,'test-token',async()=>({ok:true,json:async()=>({success:true,result:{...receipt,name:'other'}})})));
  let started=false;
  await assert.rejects(()=>startBinding({mode:'remote',target,token:'x',fetcher:async()=>({ok:false}),sessionFactory:()=>{started=true}}));
  assert.equal(started,false);
});
test('local workerd gateway and core share disposable D1',async()=>{
  const h=await startBinding({mode:'local'});
  try {
    await h.db.prepare('CREATE TABLE credentials (id TEXT PRIMARY KEY, digest TEXT, revoked INTEGER, expires_at INTEGER)').run();
    const response=await h.gateway.fetch(new Request('http://localhost/api/2.0/mlflow/experiments/get?experiment_id=x',{headers:{authorization:'Bearer synthetic-local-token-12345'}}));
    assert.equal(response.status,503); // Missing tracking tables fail closed through the full service path.
  } finally {await h.dispose();}
});
test('remote proxy uses verified token and cannot silently use local D1',async()=>{
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const root=new URL('../..',import.meta.url).pathname.replace(/\/$/,'');
  const dir=mkdtempSync(join(tmpdir(),'t02-binding-'));
  const path=join(dir,'core.json');
  const config={name:'tenjin-t02-core-local',main:`${root}/workers/core/index.mjs`,account_id:target.account_id,compatibility_date:'2026-12-06',d1_databases:[{binding:'DB',database_name:target.database_name,database_id:target.database_id,remote:true}]};
  writeFileSync(path,JSON.stringify(config));
  try {
    let hook;
    await assert.rejects(()=>startBinding({mode:'remote',target,configPath:path,token:'test-token',fetcher:async()=>({ok:true,json:async()=>({success:true,result:receipt})}),sessionFactory:async (_config,_old,auth)=>{hook=auth;return null;}}),/remote D1 proxy unavailable/);
    assert.deepEqual(await hook(),{accountId:target.account_id,apiToken:{apiToken:'test-token'}});
    writeFileSync(path,JSON.stringify({...config,r2_buckets:[{binding:'R2'}]}));
    await assert.rejects(()=>startBinding({mode:'remote',target,configPath:path,token:'test-token',fetcher:async()=>({ok:true,json:async()=>({success:true,result:receipt})}),sessionFactory:async()=>{throw Error('must not start')}}),/unsafe remote runner/);
  } finally {rmSync(dir,{recursive:true});}
});

test('unresolved DDL fixture is not reported as cleaned up',async()=>{
  const db={prepare:()=>({all:async()=>({results:[{name:'t02_fault_attempts'}]})})};
  await assert.rejects(()=>assertFaultFixturesAbsent(db),/cleanup unresolved/);
  await assertFaultFixturesAbsent({prepare:()=>({all:async()=>({results:[]})})});
});
