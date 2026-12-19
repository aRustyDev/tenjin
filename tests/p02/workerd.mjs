import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const moduleName = process.env.MINIFLARE_MODULE ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare';
const {Miniflare} = await import(moduleName);
const root = fileURLToPath(new URL('../..',import.meta.url));
const source = path => ({type:'esm',contents:readFileSync(root + path,'utf8')});
const mf = new Miniflare({workers:[
  {config:{name:'gateway',compatibilityDate:'2026-12-06',manifest:{mainModule:'workers/gateway/index.mjs',modules:{'workers/observability.mjs':source('/workers/observability.mjs'),'workers/gateway/index.mjs':source('/workers/gateway/index.mjs')}},env:{CORE:{type:'worker',worker:'core'}}}},
  {config:{name:'core',compatibilityDate:'2026-12-06',manifest:{mainModule:'workers/core/index.mjs',modules:{
    'workers/observability.mjs':source('/workers/observability.mjs'),
    'workers/core/index.mjs':source('/workers/core/index.mjs'),
    'workers/core/tracking.mjs':source('/workers/core/tracking.mjs'),
    'workers/core/registry.mjs':source('/workers/core/registry.mjs'),
    'workers/core/artifacts.mjs':source('/workers/core/artifacts.mjs'),
    'workers/artifacts/grant.mjs':source('/workers/artifacts/grant.mjs'),
  }},env:{DB:{type:'d1',id:'p02-db'}}}},
]});
try {
  const db=await mf.getD1Database('DB','core');
  for (const statement of readFileSync(root+'/workers/core/schema.sql','utf8').split(';').filter(s=>s.trim())) await db.prepare(statement).run();
  const sql=readFileSync(root+'/workers/core/tracking.sql','utf8');
  const [before,after]=sql.split('CREATE TRIGGER experiment_creation_apply AFTER INSERT ON experiment_creation BEGIN');
  const [triggerBody,rest]=after.split('\nEND;');
  for (const statement of before.split(';').filter(s=>s.trim())) await db.prepare(statement).run();
  await db.prepare('CREATE TRIGGER experiment_creation_apply AFTER INSERT ON experiment_creation BEGIN'+triggerBody+'\nEND').run();
  for (const statement of rest.split(';').filter(s=>s.trim())) await db.prepare(statement).run();
  const token='synthetic-local-token-12345';
  const digest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))).toString('hex');
  await db.prepare('INSERT INTO credentials VALUES (?, ?, 0, ?)').bind('fixture',digest,Math.floor(Date.now()/1000)+300).run();
  await db.prepare('INSERT INTO experiment_creators VALUES (?)').bind('fixture').run();
  const url=await mf.ready;
  const child=spawn(process.env.PYTHON || '/private/tmp/tenjin-p01-venv/bin/python',[root+'/tests/p02/sdk.py'],{stdio:'inherit',env:{...process.env,MLFLOW_TRACKING_TOKEN:token,TENJIN_URL:url.toString()}});
  const code=await new Promise(resolve=>child.on('exit',resolve));
  assert.equal(code,0,'stock SDK run');
  console.log('PASS stock MLflow SDK through workerd Gateway, service binding and D1');
} finally {await mf.dispose();}
