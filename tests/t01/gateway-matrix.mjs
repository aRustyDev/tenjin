// Local Gateway admission across the contract, plus real Core error comparisons.
// Only synthetic requests to Miniflare are allowed. No artifact or delivery binding.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import gateway from '../../workers/gateway/index.mjs';

// Keep bounded invocation telemetry separate from the machine-readable JSON output.
console.info = (...args) => console.error(...args);

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const rows = JSON.parse(execFileSync(process.env.PYTHON || 'python3',
  ['-B', 'scripts/t01/matrix.py'], {encoding:'utf8'}));
const snapshot = JSON.parse(read('docs/fixtures/t01/lineage-relations.json'));
const routeKey = row => row.method + ' ' + row.path;
const ledger = new Map(rows.map(row => [routeKey(row), row]));
assert.equal(ledger.size, 66);
assert.equal(rows.length, ledger.size);
const evidence = [];
for (const { method, path, retry } of rows) {
  const key = method + ' ' + path;
  const url = 'http://localhost' + path.replace(/\{[^}]+\}/g, 'fixture');
  let forwarded = false;
  const response = await gateway.fetch(new Request(url, {method}), {
    CORE: {fetch() { forwarded = true; throw new Error('unexpected downstream call'); }},
  });
  assert.equal(forwarded, false, key);
  const {error_code} = await response.json();
  assert.ok((response.status === 401 && error_code === 'UNAUTHENTICATED') ||
    (response.status === 404 && error_code === 'ENDPOINT_NOT_FOUND'), key);
  const upstream = snapshot.cases.filter(row => routeKey(row) === key);
  for (const row of upstream) assert.equal(row.retry, retry, key);
  evidence.push({method, path, retry, admission:response.status === 401 ? 'guarded' : 'unsupported',
    upstreamCases:upstream.length, comparedErrors:[]});
}
assert.equal(evidence.reduce((sum,row)=>sum+row.upstreamCases,0), snapshot.cases.length);
const { Miniflare } = await import(process.env.MINIFLARE_MODULE
  ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare');
function worker(name, paths, env) {
  return {config:{name, compatibilityDate:'2026-12-06',
    manifest:{mainModule:paths[0], modules:Object.fromEntries(paths.map(path =>
      [path,{type:'esm',contents:read(path)}]))}, env}};
}
const mf = new Miniflare({host:'127.0.0.1', handleStructuredLogs: ({message}) => console.error(message), workers:[
  worker('gateway',['workers/gateway/index.mjs','workers/observability.mjs'],{CORE:{type:'worker',worker:'core'}}),
  worker('core',['workers/core/index.mjs','workers/observability.mjs','workers/core/tracking.mjs','workers/core/registry.mjs',
    'workers/core/artifacts.mjs','workers/artifacts/grant.mjs'],{DB:{type:'d1',id:'t01'}}),
]});
try {
  const db = await mf.getD1Database('DB','core');
  for (const path of ['schema','tracking','artifacts','registry',
    'migrations/0004_local_transactions','migrations/0005_lineage']) {
    const sql = read('workers/core/' + path + '.sql').replace(/^--.*$/gm,'');
    for (const stmt of sql.match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g) || []) {
      if (stmt.trim()) await db.prepare(stmt).run();
    }
  }
  const token = crypto.randomUUID();
  const digest = Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))).toString('hex');
  await db.prepare("INSERT INTO credentials VALUES ('fixture',?,0,unixepoch()+300)").bind(digest).run();
  await db.prepare("INSERT INTO experiment_creators VALUES ('fixture')").run();
  const api = await mf.getWorker('gateway');
  async function call(route, data, expected = 200) {
    const method = data ? 'POST' : 'GET';
    const path = '/api/2.0/mlflow/' + route;
    const response = await api.fetch(new Request('http://localhost'+path, { method,
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(data) }));
    const body = await response.json();
    assert.equal(response.status, expected, route);
    const key = method+' '+path.split('?')[0];
    const oracle = snapshot.cases.find(row=>routeKey(row)===key && row.status===expected);
    if (expected !== 200) {
      assert.ok(oracle?.error, key);
      assert.equal(body.error_code,oracle.error,key);
      evidence.find(row=>routeKey(row)===key).comparedErrors.push(oracle.error);
    } else if (oracle) {
      // Compare field names on the envelope and selected nested objects. Never print values.
      const fields = Object.keys(body).sort();
      assert.deepEqual(fields, oracle.response, key);
      const entry = evidence.find(row=>routeKey(row)===key);
      entry.successFields = fields;
      if (oracle.run_info_fields) {
        const info = Object.keys(body.run.info).sort();
        assert.deepEqual(info,oracle.run_info_fields,key+' run.info');
        entry.runInfoFields = info;
        if (oracle.parameter_fields) {
          assert.equal(body.run.data.params.length,1);
          assert.deepEqual(Object.keys(body.run.data.params[0]).sort(),oracle.parameter_fields);
          entry.parameterFields = oracle.parameter_fields;
        }
      }
    }
    return body;
  }
  const discovery = await api.fetch(new Request('http://localhost/api/3.0/mlflow/server-info',
    {headers:{authorization:'Bearer '+token}}));
  // This fixture intentionally omits Transfer and signing material.
  assert.equal(discovery.status,503);
  evidence[0].withoutTransfer = discovery.status;
  const {experiment_id} = await call('experiments/create',{name:'synthetic'});
  await call('experiments/create',{name:'synthetic'},400);
  const {run:{info:{run_id}}} = await call('runs/create',{experiment_id});
  await call('runs/get?run_id=missing',undefined,404);
  const param = {run_id,key:'fixture',value:'first'};
  await call('runs/log-parameter',param);
  await call('runs/log-parameter',param);
  await call('runs/log-parameter',{...param,value:'changed'},400);
  const {run} = await call('runs/get?run_id='+run_id);
  assert.equal(run.info.experiment_id,experiment_id);
  assert.deepEqual(run.data.params,[{key:'fixture',value:'first'}]);
  for (const table of ['experiments','runs','run_params']) {
    assert.equal((await db.prepare('SELECT count(*) AS n FROM '+table).first()).n,1);
  }
  assert.equal(evidence.flatMap(row=>row.comparedErrors).length,3);
  // Lose the first successful reply only after the real Core write. The
  // stock client must replay identical bytes and leave one value per key.
  const seen = new Map();
  const targets = new Map([
    ['runs/log-parameter','run_params'], ['runs/set-tag','run_tags'], ['runs/log-metric','run_metrics'],
  ].map(([route, table]) => ['/api/2.0/mlflow/' + route, table]));
  async function assertCommitted(table) {
    const metric = table === 'run_metrics';
    const fields = metric ? 'value,timestamp,step' : 'value';
    const rows = await db.prepare(`SELECT ${fields} FROM ${table} WHERE run_id=? AND key=?`)
      .bind(run_id,'lost-reply').all();
    assert.deepEqual(rows.results, [metric ? {value:1.5,timestamp:1000,step:7} : {value:'accepted'}]);
  }
  const createExperiment = '/api/2.0/mlflow/experiments/create';
  const lookupExperiment = '/api/2.0/mlflow/experiments/get-by-name';
  let created, creates = 0, lookups = 0;
  let originFailed = false;
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization,'Bearer '+token);
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === lookupExperiment) {
        lookups++;
        assert.ok(created);
        assert.equal(url.searchParams.get('experiment_name'),'lost-create');
        const response = await api.fetch(new Request(url, {headers:{authorization:req.headers.authorization}}));
        assert.equal(response.status,200);
        const result = await response.json();
        assert.equal(result.experiment.experiment_id,created);
        res.writeHead(200,{'content-type':'application/json'});
        return res.end(JSON.stringify(result));
      }
      assert.equal(req.method,'POST');
      assert.ok(targets.has(req.url) || req.url === createExperiment);
      if (req.url === createExperiment) creates++;
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks);
      const previous = seen.get(req.url);
      if (previous) assert.deepEqual(raw,previous.raw);
      const saved = await api.fetch(new Request('http://localhost'+req.url,{
        method:'POST', headers:{authorization:req.headers.authorization,'content-type':'application/json'},
        body:raw,
      }));
      assert.equal(saved.status,200);
      const body = await saved.text();
      if (req.url === createExperiment) {
        created = JSON.parse(body).experiment_id;
        const rows = await db.prepare('SELECT experiment_id FROM experiments WHERE name=?').bind('lost-create').all();
        assert.deepEqual(rows.results,[{experiment_id:created}]);
        return res.destroy();
      }
      seen.set(req.url,{raw,count:(previous?.count ?? 0)+1});
      if (!previous) {
        await assertCommitted(targets.get(req.url));
        return res.destroy();
      }
      res.writeHead(200,{'content-type':'application/json'});
      res.end(body);
    } catch {
      // The SDK expects a failed create. A failed fixture assertion must
      // still fail the test, even if the scoped lookup subsequently works.
      originFailed = true;
      res.writeHead(400);
      res.end();
    }
  });
  server.listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    const child = spawn(process.env.PYTHON || 'python3',['-B','tests/t01/sdk_commit.py'],{
      stdio:['pipe','ignore','ignore'],timeout:30000,
      env:{PATH:process.env.PATH,NO_PROXY:'127.0.0.1',MLFLOW_ENABLE_TELEMETRY:'false',
        MLFLOW_DISABLE_AGENT_HINT:'1',MLFLOW_HTTP_REQUEST_MAX_RETRIES:'1',
        MLFLOW_HTTP_REQUEST_BACKOFF_FACTOR:'0',MLFLOW_HTTP_REQUEST_TIMEOUT:'3'}});
    const done = once(child,'close');
    child.stdin.end(JSON.stringify({port:server.address().port,token,run_id}));
    assert.equal((await done)[0],0,'stock SDK committed-write recovery failed');
    assert.equal(originFailed,false,'unexpected local origin failure');
    assert.equal(creates,1);
    assert.equal(lookups,1);
    assert.ok(created);
    // A client that recovered a lost reply can retain the ID after revocation.
    // Check direct reads as well as discovery, with an unknown-object control.
    const lookup = (path) => api.fetch(new Request('http://localhost'+path,
      {headers:{authorization:'Bearer '+token}}));
    const byId = '/api/2.0/mlflow/experiments/get?experiment_id=';
    const direct = await lookup(byId+encodeURIComponent(created));
    assert.equal(direct.status,200);
    assert.equal((await direct.json()).experiment.experiment_id,created);
    await db.prepare("DELETE FROM permissions WHERE credential_id='fixture' AND experiment_id=? AND action='read'").bind(created).run();
    const hidden = await api.fetch(new Request('http://localhost'+lookupExperiment+'?experiment_name=lost-create',
      {headers:{authorization:'Bearer '+token}}));
    assert.equal(hidden.status,404);
    const absent = await lookup(lookupExperiment+'?experiment_name=never-created');
    assert.equal(absent.status,404);
    const hiddenBody = await hidden.json();
    assert.deepEqual(hiddenBody,await absent.json());
    assert.equal(hiddenBody.error_code,'RESOURCE_DOES_NOT_EXIST');
    const denied = await lookup(byId+encodeURIComponent(created));
    const unknown = await lookup(byId+'never-created');
    assert.equal(denied.status,403);
    assert.equal(unknown.status,403);
    const deniedBody = await denied.json();
    assert.deepEqual(deniedBody,await unknown.json());
    assert.equal(deniedBody.error_code,'PERMISSION_DENIED');
    for (const body of [hiddenBody,deniedBody]) {
      assert.ok(!JSON.stringify(body).includes(created));
      assert.ok(!JSON.stringify(body).includes('lost-create'));
    }
    evidence.find(row=>row.path===createExperiment).lostResponse = {
      creates,lookups,afterRevocation:hidden.status,directAfterRevocation:denied.status,
    };
    for (const [path, table] of targets) {
      assert.equal(seen.get(path)?.count, 2, path);
      await assertCommitted(table);
    }
    // A distinct sample for the same metric must still enter the history.
    await call('runs/log-metric',{run_id,key:'lost-reply',value:1.5,timestamp:1001,step:7});
    const history = await db.prepare('SELECT timestamp FROM run_metrics WHERE run_id=? AND key=? ORDER BY timestamp')
      .bind(run_id,'lost-reply').all();
    assert.deepEqual(history.results,[{timestamp:1000},{timestamp:1001}]);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  // The lineage handler distinguishes an unknown model from a conflicting ID.
  // The T02 SDK fixture separately exercises a valid, allocated model.
  await db.prepare("INSERT INTO model_permissions VALUES ('fixture','model','write')").run();
  await call('registered-models/create',{name:'model'});
  assert.deepEqual(evidence.filter(row=>row.successFields).map(routeKey).sort(), [
    'GET /api/2.0/mlflow/runs/get',
    'POST /api/2.0/mlflow/experiments/create',
    'POST /api/2.0/mlflow/registered-models/create',
    'POST /api/2.0/mlflow/runs/create',
    'POST /api/2.0/mlflow/runs/log-parameter',
  ]);
  assert.deepEqual(evidence.filter(row=>row.runInfoFields).map(routeKey).sort(), [
    'GET /api/2.0/mlflow/runs/get',
    'POST /api/2.0/mlflow/runs/create',
  ]);
  assert.deepEqual(evidence.filter(row=>row.parameterFields).map(routeKey), ['GET /api/2.0/mlflow/runs/get']);
  const createPath = '/api/2.0/mlflow/model-versions/create';
  async function rejectVersion(model_id, status, code) {
    const response = await api.fetch(new Request('http://localhost'+createPath, {
      method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify({name:'model',run_id,source:'models:/m-fixture',model_id}),
    }));
    assert.equal(response.status,status);
    assert.equal((await response.json()).error_code,code);
    assert.equal((await db.prepare('SELECT count(*) AS n FROM model_versions').first()).n,0);
    return status;
  }
  evidence.find(row=>row.path===createPath).modelUri = {
    missing:await rejectVersion('m-fixture',404,'RESOURCE_DOES_NOT_EXIST'),
    mismatched:await rejectVersion('m-other',400,'INVALID_PARAMETER_VALUE'),
  };
  // Exercise the same allocated model through both read paths. Only the
  // synthetic file receipt is seeded. No object storage or sender is bound.
  async function scoped(route, status, body) {
    const response = await api.fetch(new Request('http://localhost/api/2.0/mlflow/'+route, {
      method:body ? 'POST' : 'GET',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify(body),
    }));
    assert.equal(response.status,status,route.split('/')[0]);
    return response.json();
  }
  const logged = await scoped('logged-models',200,{name:'candidate',experiment_id,source_run_id:run_id});
  const id = logged.model.info.model_id;
  const source = 'models:/'+id;
  await db.prepare(`INSERT INTO artifact_uploads
    (upload_id,experiment_id,run_id,path,object_key,num_parts,state,size)
    VALUES ('receipt',?,?,?,'fixture-object',1,'available',1)`)
    .bind(experiment_id,run_id,'models/'+id+'/artifacts/MLmodel').run();
  await db.prepare("INSERT INTO model_permissions VALUES ('fixture','model','read')").run();
  const version = {name:'model',run_id,source,model_id:id};
  await scoped('model-versions/create',200,version);
  const route = 'model-versions/get?name=model&version=1';
  const direct = (await scoped(route,200)).model_version;
  assert.equal(direct.source,source);
  assert.equal(direct.run_id,run_id);
  assert.equal(Object.hasOwn(direct,'model_id'),snapshot.relationships['registry-version'].raw_model_id_present);
  const modelRoute = 'logged-models/'+id;
  const info = (await scoped(modelRoute,200)).model.info;
  assert.equal(info.model_id,id);
  assert.deepEqual(JSON.parse(info.tags.find(tag=>tag.key==='mlflow.modelVersions').value),
    [{name:'model',version:'1'}]);

  // Model and source privileges are independent, including on a known ID.
  await db.prepare("DELETE FROM model_permissions WHERE credential_id='fixture' AND name='model' AND action='read'").run();
  assert.deepEqual((await scoped(modelRoute,200)).model.info.tags,[]);
  assert.deepEqual(await scoped(route,403),await scoped('model-versions/get?name=unknown&version=1',403));
  await db.prepare("INSERT INTO model_permissions VALUES ('fixture','model','read')").run();
  await db.prepare("DELETE FROM permissions WHERE credential_id='fixture' AND experiment_id=? AND action='read'").bind(experiment_id).run();
  assert.deepEqual(await scoped(modelRoute,404),await scoped('logged-models/m-absent',404));
  assert.deepEqual(await scoped(route,404),await scoped('model-versions/get?name=model&version=2',404));
  await scoped('model-versions/create',404,version);
  // Restoring the source alone must not expose a Registry link. Reuse the
  // original IDs and session to detect a cached denial or cached grant.
  await db.prepare("DELETE FROM model_permissions WHERE credential_id='fixture' AND name='model' AND action='read'").run();
  await db.prepare("INSERT INTO permissions VALUES ('fixture',?,'read')").bind(experiment_id).run();
  assert.deepEqual((await scoped(modelRoute,200)).model.info.tags,[]);
  assert.deepEqual(await scoped(route,403),await scoped('model-versions/get?name=unknown&version=1',403));
  await db.prepare("INSERT INTO model_permissions VALUES ('fixture','model','read')").run();
  const [restoredModel,restoredVersion] = await Promise.all([scoped(modelRoute,200),scoped(route,200)]);
  assert.deepEqual(restoredVersion.model_version,direct);
  assert.deepEqual(restoredModel.model.info,info);
  const counts = await db.prepare(`SELECT (SELECT count(*) FROM model_versions) AS versions,
    (SELECT count(*) FROM model_version_files) AS pins,
    (SELECT count(*) FROM registry_audit WHERE action='model_version.created') AS audit,
    (SELECT count(*) FROM registry_events WHERE event_type='model_version.created') AS events,
    (SELECT count(*) FROM webhook_deliveries) AS deliveries`).first();
  assert.deepEqual(counts,{versions:1,pins:1,audit:1,events:1,deliveries:0});
  evidence.find(row=>row.path===createPath).lineageScope = {
    directModelIdPresent:Object.hasOwn(direct,'model_id'),modelReadRevoked:403,sourceReadRevoked:404,...counts,
  };
  assert.ok(JSON.parse(read('docs/fixtures/t01/lineage.json')).registry_version.model_link_passed);
  console.log(JSON.stringify(evidence,null,2));
} finally {
  await mf.dispose();
}
