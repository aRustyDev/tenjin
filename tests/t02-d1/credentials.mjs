import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {prepareFixture,recoveryHandle,install,verify,scopeExperiment,revoke,verifyRevoked} from '../../scripts/t02-d1/credentials.mjs';
const {Miniflare}=await import(process.env.MINIFLARE_MODULE ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare');
const root=fileURLToPath(new URL('../..',import.meta.url));
const file=p=>({type:'esm',contents:readFileSync(root+'/'+p,'utf8')});
const mf=new Miniflare({workers:[
 {config:{name:'gateway',compatibilityDate:'2026-12-06',manifest:{mainModule:'workers/gateway/index.mjs',modules:{'workers/observability.mjs':file('workers/observability.mjs'),'workers/gateway/index.mjs':file('workers/gateway/index.mjs')}},env:{CORE:{type:'worker',worker:'core'}}}},
 {config:{name:'core',compatibilityDate:'2026-12-06',manifest:{mainModule:'workers/core/index.mjs',modules:Object.fromEntries(['workers/core/index.mjs','workers/observability.mjs','workers/core/tracking.mjs','workers/core/registry.mjs','workers/core/artifacts.mjs','workers/artifacts/grant.mjs'].map(p=>[p,file(p)]))},env:{DB:{type:'d1',id:'fixture'}}}},
]});
try {
 const db=await mf.getD1Database('DB','core');
 for(const p of ['schema.sql','tracking.sql','artifacts.sql','registry.sql','migrations/0004_local_transactions.sql','migrations/0005_lineage.sql']) {
  const sql=readFileSync(root+'/workers/core/'+p,'utf8').replace(/^--.*$/gm,'');
  for(const statement of sql.match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g) || []) if(statement.trim()) await db.prepare(statement).run();
 }
 for(const seconds of [0,901,true,1.5]) assert.throws(()=>prepareFixture({lifetimeSeconds:seconds}));
 const bad=prepareFixture();
 await db.prepare("CREATE TRIGGER deny_grant BEFORE INSERT ON model_permissions BEGIN SELECT RAISE(ABORT,'injected'); END").run();
 await assert.rejects(install(db,bad));
 assert.equal(await db.prepare('SELECT count(*) n FROM credentials WHERE id=?').bind(bad.credential_id).first('n'),0);
 assert.equal(await db.prepare('SELECT count(*) n FROM experiment_creators WHERE credential_id=?').bind(bad.credential_id).first('n'),0);
 await db.prepare('DROP TRIGGER deny_grant').run();
 const f=prepareFixture();
 const absent=prepareFixture();
 const failed={prepare:db.prepare.bind(db),async batch(){throw Error('write failed')}};
 await assert.rejects(install(failed,absent));
 assert.equal(await db.prepare('SELECT count(*) n FROM credentials WHERE id=?').bind(absent.credential_id).first('n'),0);
 assert.equal(await verifyRevoked(db,absent),true);
 await revoke(db,absent);
 await db.prepare('INSERT INTO experiment_creators VALUES (?)').bind(absent.credential_id).run();
 assert.equal(await verifyRevoked(db,absent),false);
 await assert.rejects(revoke(db,absent));
 await db.prepare('DELETE FROM experiment_creators WHERE credential_id=?').bind(absent.credential_id).run();
 // Simulate a committed D1 batch whose response is lost.
 let loseNext=true;
 const lost={prepare:db.prepare.bind(db),async batch(statements){const result=await db.batch(statements);if(loseNext){loseNext=false;throw Error('lost response')}return result}};
 await install(lost,f);
 assert.equal(await verify(db,f),true);
 const gateway=await mf.getWorker('gateway');
 const call=(route,body,token=f.token)=>gateway.fetch(new Request('http://localhost/api/2.0/mlflow/'+route,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)}));
 const create=await call('experiments/create',{name:f.experiment_name});
 assert.equal(create.status,200);
 const id=(await create.json()).experiment_id;
 await scopeExperiment(db,f,id);
 assert.equal(await verify(db,f,{experimentId:id}),true);
 assert.equal((await call('experiments/create',{name:'other'})).status,403);
 assert.equal((await call('runs/create',{experiment_id:id})).status,200);
 assert.equal((await call('registered-models/create',{name:f.model_name})).status,200);
 assert.equal((await call('registered-models/create',{name:'neighbor-model'})).status,403);
 await db.prepare("INSERT INTO experiments VALUES ('neighbor','neighbor')").run();
 assert.equal((await call('runs/create',{experiment_id:'neighbor'})).status,403);
 loseNext=true;
 await revoke(lost,f);
 assert.equal(await verifyRevoked(db,f),true);
 const handle=recoveryHandle(f);
 assert.equal('token' in handle,false);
 await assert.rejects(revoke(db,{...handle,digest:'wrong'}));
 await revoke(db,handle);
 assert.equal((await call('runs/create',{experiment_id:id})).status,403);
 const expired=prepareFixture({now:Math.floor(Date.now()/1000)-5,lifetimeSeconds:1});
 await assert.rejects(install(db,expired));
 await revoke(db,expired);
 assert.equal((await call('runs/create',{experiment_id:id},expired.token)).status,403);
 const extra=prepareFixture();
 await install(db,extra);
 const created=await call('experiments/create',{name:extra.experiment_name},extra.token);
 const extraId=(await created.json()).experiment_id;
 await db.prepare("INSERT INTO permissions VALUES (?, 'neighbor', 'read')").bind(extra.credential_id).run();
 await assert.rejects(scopeExperiment(db,extra,extraId));
 assert.equal(await db.prepare('SELECT count(*) n FROM experiment_creators WHERE credential_id=?').bind(extra.credential_id).first('n'),0);
 await revoke(db,extra);
 console.log('PASS atomic lifecycle, reconciliation, scope, expiry and revocation through local Gateway and D1');
} finally {await mf.dispose();}
