import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import gateway from '../../workers/gateway/index.mjs';
import core from '../../workers/core/index.mjs';

const sqlite = new DatabaseSync(':memory:');
const base = new URL('../..', import.meta.url);
sqlite.exec(readFileSync(new URL('workers/core/schema.sql', base), 'utf8'));
sqlite.exec(readFileSync(new URL('workers/core/tracking.sql', base), 'utf8'));
const token='synthetic-local-token-12345';
const digest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))).toString('hex');
sqlite.prepare('INSERT INTO credentials VALUES (?, ?, 0, ?)').run('fixture',digest,Math.floor(Date.now()/1000)+300);
sqlite.prepare('INSERT INTO experiment_creators VALUES (?)').run('fixture');
const DB={
  prepare(sql) { return { bind(...args) { return { async first() {return sqlite.prepare(sql).get(...args) ?? null;},
    async all() {return {results:sqlite.prepare(sql).all(...args)};},
    async run() {return {meta:{changes:sqlite.prepare(sql).run(...args).changes}};} };} };},
  async batch(statements) { sqlite.exec('BEGIN'); try {const results=[]; for (const statement of statements) results.push(await statement.run()); sqlite.exec('COMMIT'); return results;} catch (e) {sqlite.exec('ROLLBACK'); throw e;} },
};
const CORE={fetch:request=>core.fetch(request,{DB})};
const server=createServer(async (req,res)=>{
  try {
    const chunks=[]; for await (const chunk of req) chunks.push(chunk);
    const init={method:req.method,headers:req.headers};
    if (chunks.length) init.body=Buffer.concat(chunks);
    const response=await gateway.fetch(new Request(`http://127.0.0.1${req.url}`,init),{CORE});
    res.writeHead(response.status,Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (e) {console.error(e);res.writeHead(500);res.end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
try {
  const child=spawn(process.env.PYTHON || '/private/tmp/tenjin-p01-venv/bin/python', [new URL('sdk.py',import.meta.url).pathname], {stdio:'inherit',env:{...process.env,MLFLOW_TRACKING_TOKEN:token,TENJIN_URL:`http://127.0.0.1:${server.address().port}`}});
  const code=await new Promise(resolve=>child.on('exit',resolve));
  if (code!==0) process.exitCode=1;
  const run=sqlite.prepare('SELECT run_id FROM runs').get();
  const foreign='foreign-local-token-12345';
  const foreignDigest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(foreign))).toString('hex');
  sqlite.prepare('INSERT INTO credentials VALUES (?, ?, 0, ?)').run('foreign',foreignDigest,Math.floor(Date.now()/1000)+300);
  const call = (credential, method, path, body) => gateway.fetch(new Request(`http://localhost/api/2.0/mlflow/${path}`, { method, headers:{authorization:`Bearer ${credential}`}, ...(body ? {body:JSON.stringify(body)} : {}) }), {CORE});
  assert.equal((await call(foreign,'GET',`runs/get?run_id=${run.run_id}`)).status,403);
  assert.equal((await call(foreign,'GET','experiments/get-by-name?experiment_name=p02-test')).status,404);
  assert.equal((await call(foreign,'POST','runs/set-tag',{run_id:run.run_id,key:'foreign',value:'x'})).status,403);
  assert.equal(sqlite.prepare("SELECT count(*) AS count FROM run_tags WHERE key='foreign'").get().count,0);
  sqlite.prepare("UPDATE credentials SET revoked=1 WHERE id='fixture'").run();
  assert.equal((await call(token,'POST','runs/set-tag',{run_id:run.run_id,key:'revoked',value:'x'})).status,403);
  assert.equal(sqlite.prepare("SELECT count(*) AS count FROM run_tags WHERE key='revoked'").get().count,0);
  console.log('PASS foreign and revoked tracking access leaves state unchanged');
} finally {await new Promise(resolve=>server.close(resolve));sqlite.close();}
