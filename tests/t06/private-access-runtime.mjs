import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
if (!process.env.MINIFLARE_MODULE || process.env.TENJIN_R2_LIVE!=='0') throw Error('local Miniflare and TENJIN_R2_LIVE=0 required');
const {Miniflare}=await import(pathToFileURL(process.env.MINIFLARE_MODULE).href);
const files=['tests/t06/access-core-worker.mjs','tests/t06/access-caller-worker.mjs','workers/core/export-access.mjs','workers/core/export-authority.mjs'];
const modules=Object.fromEntries(await Promise.all(files.map(async file=>[file,{type:'esm',contents:await readFile(file,'utf8') }])));
const directory=await mkdtemp(join(tmpdir(),'tenjin-access-'));
let mf;
try {
  mf=new Miniflare({resourcePersistencePath:directory,workers:[
    {config:{name:'caller',compatibilityDate:'2026-12-06',manifest:{mainModule:files[1],modules},env:{CORE:{type:'worker',worker:'core'}}}},
    {config:{name:'core',compatibilityDate:'2026-12-06',manifest:{mainModule:files[0],modules},env:{DB:{type:'d1',id:'private-access-db'}}}},
  ]});
  const db=await mf.getD1Database('DB','core');
  await db.prepare('CREATE TABLE runs(run_id TEXT PRIMARY KEY,experiment_id TEXT NOT NULL,user_id TEXT NOT NULL,start_time INTEGER NOT NULL,run_name TEXT NOT NULL)').run();
  for(const file of ['workers/core/schema.sql','workers/core/migrations/0008_export_jobs.sql','workers/core/migrations/0009_export_page_intents.sql','workers/core/migrations/0012_export_retention.sql']) {
    const sql=(await readFile(file,'utf8')).replace(/^\s*--.*$/gm,'');
    await db.batch(sql.match(/\s*(?:CREATE TRIGGER\b[\s\S]*?\bEND|[^;]+);/g).map(s=>db.prepare(s)));
  }
  await db.prepare("INSERT INTO runs VALUES ('one-run','one','private',1,'A'),('neighbor-run','neighbor','secret',2,'B'),('old-max','one','old',3,'C')").run();
  const token='fixture-private-token-123456', digest=createHash('sha256').update(token).digest('hex');
  await db.prepare('INSERT INTO credentials VALUES (?,?,0,?)').bind('owner',digest,Math.floor(Date.now()/1000)+300).run();
  await db.prepare("INSERT INTO permissions VALUES ('owner','one','read'),('owner','one','export')").run();
  const caller=await mf.getWorker('caller');
  const req=(path,body)=>new Request(`https://core.internal${path}`,{method:body?'POST':'GET',headers:{authorization:`Bearer ${token}`,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  const response=await caller.fetch(req('/internal/export/admit',{requestId:'fixture',bounds:{experimentIds:['one']},fields:['id'],maxPages:2}));
  assert.equal(response.status,200);
  const job=await response.json();
  const previous=await db.prepare("SELECT rowid AS id FROM runs WHERE run_id='old-max'").first();
  await db.prepare("DELETE FROM runs WHERE run_id='old-max'").run();
  await db.prepare("INSERT INTO runs VALUES ('late','one','late-private',4,'D')").run();
  assert.equal((await db.prepare("SELECT rowid AS id FROM runs WHERE run_id='late'").first()).id,previous.id);
  assert.equal((await db.prepare("SELECT sequence FROM export_run_sequences WHERE run_id='late'").first()).sequence,4);
  const path=`/internal/export/status/${job.id}`;
  assert.equal((await caller.fetch(req(path))).status,200);
  const page=await caller.fetch(req(`/internal/export/page/${job.id}`,{cursor:null,fields:['user_id'],experimentIds:['neighbor']}));
  assert.deepEqual(await page.json(),{rows:[{id:'one-run'}],next:null});
  await db.prepare("DELETE FROM permissions WHERE credential_id='owner' AND action='read'").run();
  assert.equal((await caller.fetch(req(path))).status,404);
  console.log('PASS private Worker service binding enforces live scoped Core access');
} finally {await mf?.dispose();await rm(directory,{recursive:true,force:true});}
