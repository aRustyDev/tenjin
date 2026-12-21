import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import gateway from '../../workers/gateway/index.mjs';
import core from '../../workers/core/index.mjs';

test('metric history is scoped, paginated and rejects stale authority', async () => {
  const sqlite=new DatabaseSync(':memory:');
  const db={prepare(sql){
    const bind=(...args)=>({async run(){const r=sqlite.prepare(sql).run(...args);return {meta:{changes:r.changes}}},async first(){return sqlite.prepare(sql).get(...args)??null},async all(){return {results:sqlite.prepare(sql).all(...args)}}});
    return {bind,...bind()};
  }};
  for(const file of ['schema.sql','tracking.sql']) sqlite.exec(readFileSync(new URL('../../workers/core/'+file,import.meta.url),'utf8'));
  const bearer='abcdefghijklmnop123456789';
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(bearer))),b=>b.toString(16).padStart(2,'0')).join('');
  sqlite.prepare('INSERT INTO credentials VALUES (?,?,0,?)').run('actor',digest,Math.floor(Date.now()/1000)+300);
  sqlite.exec("INSERT INTO experiments VALUES ('exp','one'); INSERT INTO runs VALUES ('run','exp','user',1,'run'); INSERT INTO permissions VALUES ('actor','exp','read'); INSERT INTO run_metrics VALUES ('run','loss',0.3,102,2),('run','loss',0.5,100,0),('run','loss',0.4,101,1),('run','損失',1,100,0),('run','損失',2,101,1)");
  const call=async query=>gateway.fetch(new Request('http://localhost/api/2.0/mlflow/metrics/get-history?'+query,{headers:{authorization:'Bearer '+bearer}}),{CORE:{fetch:r=>core.fetch(r,{DB:db,SEARCH_CURSOR_KEY:'ab'.repeat(32)})}});
  try {
    const first=await call('run_id=run&metric_key=loss&max_results=2');
    assert.equal(first.status,200);
    const page=await first.json();
    assert.deepEqual(page.metrics.map(x=>x.value),[0.5,0.4]);
    assert.equal((await call('run_uuid=run&metric_key=loss')).status,200);
    assert.equal((await call('run_uuid=run&metric_key=loss&max_results=25000')).status,200);
    assert.equal((await call('run_id=run&run_uuid=other&metric_key=loss')).status,400);
    assert.equal((await call('run_id=run&metric_key=loss&max_results=2&page_token='+encodeURIComponent(page.next_page_token+'a'))).status,400);
    assert.equal((await call('run_id=run&metric_key=loss&max_results=2&page_token='+encodeURIComponent(page.next_page_token+'.'))).status,400);
    assert.equal((await call('run_id=run&metric_key=loss&page_token=')).status,400);
    const unicode=await (await call('run_id=run&metric_key='+encodeURIComponent('損失')+'&max_results=1')).json();
    assert.equal((await call('run_id=run&metric_key='+encodeURIComponent('損失')+'&max_results=1&page_token='+encodeURIComponent(unicode.next_page_token))).status,200);
    assert.equal((await call('run_id=missing&metric_key=loss')).status,403);
    const second=await call('run_id=run&metric_key=loss&max_results=2&page_token='+encodeURIComponent(page.next_page_token));
    assert.deepEqual((await second.json()).metrics.map(x=>x.value),[0.3]);
    assert.equal((await call('run_id=run&metric_key=other&max_results=2&page_token='+encodeURIComponent(page.next_page_token))).status,400);
    sqlite.exec("DELETE FROM permissions WHERE credential_id='actor'");
    assert.equal((await call('run_id=run&metric_key=loss')).status,403);
  } finally {sqlite.close()}
});
