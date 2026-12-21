import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startBinding } from '../../scripts/t02-d1/binding.mjs';

const root = fileURLToPath(new URL('../..',import.meta.url));
const read = path => readFileSync(root+'/'+path,'utf8');
const binding = await startBinding({mode:'local',cursorKey:'f8'.repeat(32)});
const {db,gateway} = binding;
try {
  const manifest = JSON.parse(read('scripts/t02-d1/manifest.json'));
  const prototype = JSON.parse(read('scripts/t02-d1/prototype-manifest.json'));
  for (const path of [...manifest.fresh,...manifest.lineage,...prototype.after_lineage]) {
    for (const sql of read(path).replace(/^--.*$/gm,'').match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g) || []) {
      if (sql.trim()) await db.prepare(sql).run();
    }
  }
  const writer = 'synthetic-experiment-writer', reader = 'synthetic-experiment-reader';
  for (const [id,token] of [['writer',writer],['reader',reader]]) {
    await db.prepare('INSERT INTO credentials VALUES (?,?,0,unixepoch()+300)')
      .bind(id,createHash('sha256').update(token).digest('hex')).run();
  }
  await db.prepare("INSERT INTO experiment_creators VALUES ('writer')").run();
  await db.prepare("INSERT INTO experiments VALUES ('hidden','hidden')").run();
  const child = spawn(process.env.PYTHON || 'python3',['-B',root+'/tests/t02-d1/sdk-experiments.py'],{
    stdio:'inherit',env:{PATH:process.env.PATH,TMPDIR:process.env.TMPDIR,TENJIN_URL:binding.url,
      MLFLOW_TRACKING_TOKEN:writer,MLFLOW_DISABLE_AGENT_HINT:'1',MLFLOW_ENABLE_TELEMETRY:'false',MLFLOW_HTTP_REQUEST_MAX_RETRIES:'0'},
  });
  assert.equal(await new Promise((resolve,reject) => {child.on('error',reject); child.on('exit',resolve);}),0);
  const call = (token,route,body) => gateway.fetch(new Request('http://localhost/api/2.0/mlflow/experiments/'+route,{
    method:body ? 'POST' : 'GET',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:body ? JSON.stringify(body) : undefined,
  }));
  const {experiment_id} = await db.prepare("SELECT experiment_id FROM experiments WHERE name='café'").first();
  const projection = async () => (await db.prepare("SELECT content FROM tracking_search WHERE entity='experiment' AND entity_id=?")
    .bind(experiment_id).all()).results.map(r => r.content);
  assert.deepEqual(await projection(),['café']);
  await db.prepare("INSERT INTO permissions VALUES ('reader',?,'read')").bind(experiment_id).run();
  const readPage = await (await call(reader,'search?view_type=ALL')).json();
  assert.deepEqual(readPage.experiments.map(e => e.experiment_id),[experiment_id]);
  for (const [action,extra] of [['delete',{}],['restore',{}],['update',{new_name:'blocked'}],['delete-experiment-tag',{key:'keep'}]]) {
    assert.equal((await call(reader,action,{experiment_id,...extra})).status,403);
    assert.equal((await call(writer,action,{experiment_id:'hidden',...extra})).status,403);
  }
  assert.equal((await call(writer,'delete',{experiment_id})).status,200);
  assert.deepEqual(await projection(),[]);
  const rejected = await call(writer,'update',{experiment_id,new_name:'blocked'});
  assert.equal((await rejected.json()).error_code,'INVALID_STATE');
  assert.equal((await call(writer,'restore',{experiment_id})).status,200);
  assert.deepEqual(await projection(),['café']);
  const query = 'search?order_by=name%20ASC&max_results=1';
  const first = await (await call(writer,query)).json();
  assert.equal(first.experiments[0].experiment_id,experiment_id);
  assert.ok(first.next_page_token);
  const page = query+'&page_token='+encodeURIComponent(first.next_page_token);
  assert.equal((await call(reader,page)).status,400);
  for (const invalid of [page+'x',query+'&page_token=',page+'&view_type=ALL',query+'&max_results=3','search?filter=invalid','search?order_by=unknown']) {
    assert.equal((await call(writer,invalid)).status,400);
  }
  const second = await (await call(writer,page)).json();
  assert.deepEqual(second.experiments.map(e => e.name),['original']);
  await db.prepare("DELETE FROM permissions WHERE credential_id='writer' AND experiment_id=? AND action='read'")
    .bind(second.experiments[0].experiment_id).run();
  assert.deepEqual((await (await call(writer,page)).json()).experiments,[]);
  await db.prepare("UPDATE credentials SET revoked=1 WHERE id='writer'").run();
  assert.equal((await call(writer,page)).status,403);
  assert.equal((await call(writer,'delete',{experiment_id})).status,403);
  assert.deepEqual(await projection(),['café']);
  assert.equal((await db.prepare('SELECT count(*) n FROM runs').first()).n,0);
  console.log('PASS scoped GET search, authenticated cursors, revocation, FTS and lifecycle atomicity');
} finally { await binding.dispose(); }
