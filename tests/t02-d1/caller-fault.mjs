import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {assertFaultFixturesAbsent} from '../../scripts/t02-d1/binding.mjs';
import {prepareFixture,install,scopeExperiment,revoke,verifyRevoked} from '../../scripts/t02-d1/credentials.mjs';

async function sdkLostReply(url,fixture,runId) {
  assert.equal(url.hostname,'127.0.0.1');
  const script=fileURLToPath(new URL('./caller-fault.py',import.meta.url));
  const code=await new Promise((resolve,reject)=>{
    const child=spawn(process.env.PYTHON || 'python3',['-B',script],{
      stdio:'inherit',timeout:60000,
      env:{PATH:process.env.PATH,TMPDIR:process.env.TMPDIR,TENJIN_URL:url.origin,
        TENJIN_MODEL:fixture.model_name,TENJIN_RUN:runId,MLFLOW_TRACKING_TOKEN:fixture.token,
        MLFLOW_ENABLE_TELEMETRY:'false',MLFLOW_DISABLE_AGENT_HINT:'1',NO_PROXY:'127.0.0.1,localhost',
        MLFLOW_HTTP_REQUEST_MAX_RETRIES:'1',MLFLOW_HTTP_REQUEST_BACKOFF_FACTOR:'0',MLFLOW_HTTP_REQUEST_TIMEOUT:'3'},
    });
    child.once('error',reject);
    child.once('close',resolve);
  });
  assert.equal(code,0,'stock SDK witness failed');
}

async function versionEffects(db,fixture,runId) {
  const name=fixture.model_name;
  return db.prepare(`SELECT
    (SELECT count(*) FROM model_versions WHERE name=?) AS versions,
    (SELECT count(*) FROM model_version_files WHERE name=?) AS pins,
    (SELECT count(*) FROM registry_audit WHERE action='model_version.created' AND name=? AND actor_id=?) AS audits,
    (SELECT count(*) FROM registry_events WHERE event_type='model_version.created'
       AND json_extract(payload,'$.name')=? AND json_extract(payload,'$.run_id')=?
       AND json_extract(payload,'$.source')=?) AS events,
    (SELECT count(*) FROM webhook_deliveries) AS deliveries`)
    .bind(name,name,name,fixture.credential_id,name,runId,`runs:/${runId}/lost`).first();
}

export async function exerciseLostCreate({db,call,fixture,experimentId,runId,url}) {
  const neighbor=prepareFixture();
  const selected={name:fixture.model_name,source:`runs:/${runId}/lost`,run_id:runId};
  const lost=()=>call('model-versions/create',{body:selected});
  const setupModel=async (owner,experiment,run)=>{
    const response=await call('registered-models/create',{token:owner.token,body:{name:owner.model_name}});
    assert.equal(response.status,200);
    await db.prepare(`INSERT INTO artifact_uploads(upload_id,experiment_id,run_id,path,object_key,num_parts,state)
      VALUES (?,?,?,'lost/file',?,1,'available')`).bind(crypto.randomUUID(),experiment,run,crypto.randomUUID()).run();
  };
  const empty={versions:0,pins:0,audits:0,events:0,deliveries:0};
  const committed={versions:1,pins:1,audits:1,events:1,deliveries:0};
  await assertFaultFixturesAbsent(db);
  await setupModel(fixture,experimentId,runId);
  try {
    // No counter, an empty counter and multiple rows must fail before Core.
    for (const count of [null,0,2]) {
      if (count===0) await db.prepare('CREATE TABLE t02_fault_attempts(n INTEGER NOT NULL)').run();
      if (count===2) await db.prepare('INSERT INTO t02_fault_attempts VALUES (0),(0)').run();
      assert.equal((await lost()).status,503);
      assert.deepEqual(await versionEffects(db,fixture,runId),empty);
    }
    assert.deepEqual((await db.prepare('SELECT n FROM t02_fault_attempts').all()).results,[{n:0},{n:0}]);
    await db.prepare('DELETE FROM t02_fault_attempts').run();
    await db.prepare('INSERT INTO t02_fault_attempts VALUES (0)').run();
    await sdkLostReply(url,fixture,runId);
    const attempts=async()=>assert.deepEqual((await db.prepare('SELECT n FROM t02_fault_attempts').all()).results,[{n:1}]);
    await attempts();
    assert.deepEqual(await versionEffects(db,fixture,runId),committed);

    // A second actor can use the same directory name on its own model.
    await install(db,neighbor);
    const experiment=await call('experiments/create',{token:neighbor.token,body:{name:neighbor.experiment_name}});
    assert.equal(experiment.status,200);
    const otherExperiment=(await experiment.json()).experiment_id;
    await scopeExperiment(db,neighbor,otherExperiment);
    const run=await call('runs/create',{token:neighbor.token,body:{experiment_id:otherExperiment,run_name:'neighbor'}});
    assert.equal(run.status,200);
    const otherRun=(await run.json()).run.info.run_id;
    await setupModel(neighbor,otherExperiment,otherRun);
    const body={name:neighbor.model_name,run_id:otherRun,source:`runs:/${otherRun}/lost`};
    assert.equal((await call('model-versions/create',{token:neighbor.token,body})).status,200);
    assert.deepEqual(await versionEffects(db,neighbor,otherRun),committed);
    await revoke(db,fixture);
    assert.equal(await verifyRevoked(db,fixture),true);
    const readVersion=owner=>call(`model-versions/get?name=${owner.model_name}&version=1`,{token:owner.token,method:'GET'});
    assert.equal((await readVersion(fixture)).status,403);
    assert.equal((await readVersion(neighbor)).status,200);
    assert.deepEqual(await versionEffects(db,fixture,runId),committed);
    await attempts();
    console.log('PASS fail-closed counters, one SDK attempt, one version, pin, audit and event, unaffected neighbor, zero deliveries');
  } finally {
    try {
      await revoke(db,neighbor);
      assert.equal(await verifyRevoked(db,neighbor),true);
    } finally {
      await db.prepare('DROP TABLE IF EXISTS t02_fault_attempts').run();
      await assertFaultFixturesAbsent(db);
    }
  }
}
