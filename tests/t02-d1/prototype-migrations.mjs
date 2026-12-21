import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {startBinding} from '../../scripts/t02-d1/binding.mjs';
import {exportState} from '../../workers/core/export-state.mjs';

const historical = JSON.parse(readFileSync(new URL('../../scripts/t02-d1/manifest.json', import.meta.url), 'utf8'));
const prototype = JSON.parse(readFileSync(new URL('../../scripts/t02-d1/prototype-manifest.json', import.meta.url), 'utf8'));
for (const populated of [false, true]) {
 const harness = await startBinding({mode:'local'});
 try {
  const apply = async path => {
    const sql = readFileSync(new URL('../../'+path, import.meta.url), 'utf8').replace(/^--.*$/gm, '');
    for (const statement of sql.match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g) || []) {
      if (statement.trim()) await harness.db.prepare(statement).run();
    }
  };
  for (const path of [...historical.fresh,...historical.lineage]) await apply(path);
  if (populated) {
    await harness.db.prepare("INSERT INTO registered_models(name,created_at,actor_id) VALUES ('existing',1,'fixture')").run();
    await harness.db.prepare("INSERT INTO webhook_subscriptions VALUES ('existing-sub',1,'registered_model.created',1)").run();
    await harness.db.prepare("INSERT INTO registered_models(name,created_at,actor_id) VALUES ('historical-event',2,'fixture')").run();
    await harness.db.prepare("INSERT INTO experiments VALUES ('legacy-e','legacy')").run();
    await harness.db.prepare("INSERT INTO runs VALUES ('legacy-r','legacy-e','fixture',1,'legacy')").run();
    await harness.db.prepare("INSERT INTO artifact_uploads(upload_id,experiment_id,run_id,path,object_key,num_parts,state) VALUES ('legacy-upload','legacy-e','legacy-r','model/file','legacy-key',1,'available')").run();
    await harness.db.prepare("INSERT INTO model_versions(name,version,run_id,source,directory,created_at,actor_id) VALUES ('existing',1,'legacy-r','runs:/legacy-r/model','model',1,'fixture')").run();
  }
  for (const path of prototype.after_lineage) {
    await apply(path);
    if (populated && path.endsWith('/0008_export_jobs.sql')) {
      await harness.db.prepare("INSERT INTO export_jobs(id,principal,request_id,request_json,status) VALUES ('legacy-job','fixture','legacy-request','{}','pending')").run();
    }
  }
  for (const table of ['hook_event_snapshots', 'hook_receipts', 'export_jobs', 'experiment_lifecycle']) {
    const result = await harness.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").bind(table).first();
    assert.equal(result?.name, table);
  }
  await harness.db.prepare("INSERT INTO export_jobs(id,principal,request_id,request_json,status) VALUES ('migration-job','fixture','migration-request','{}','pending')").run();
  const claim = await exportState(harness.db).claim('migration-job', 'fixture-worker', 1, 30);
  assert.equal(claim?.status, 'running');
  assert.equal(claim?.fence, 1);
  if (populated) {
    assert.equal((await harness.db.prepare("SELECT count(*) n FROM export_retention WHERE job_id='legacy-job'").first()).n, 0);
    assert.equal((await exportState(harness.db).claim('legacy-job', 'fixture-worker', 1, 30))?.status, 'running');
    assert.equal((await harness.db.prepare("SELECT count(*) n FROM registered_models WHERE name IN ('existing','historical-event')").first()).n,2);
    assert.equal((await harness.db.prepare('SELECT count(*) n FROM webhook_deliveries').first()).n,1);
    assert.equal((await harness.db.prepare('SELECT count(*) n FROM hook_event_snapshots').first()).n,0);
    const experiment = await harness.db.prepare("SELECT lifecycle_stage, creation_time FROM experiment_lifecycle WHERE experiment_id='legacy-e'").first();
    assert.equal(experiment.lifecycle_stage,'active');
    assert.equal(experiment.creation_time,0);
    const legacy = await harness.db.prepare("SELECT storage_profile FROM artifact_uploads WHERE upload_id='legacy-upload'").first();
    assert.equal(legacy.storage_profile,null);
    const pin = await harness.db.prepare("SELECT upload_id FROM model_version_files WHERE name='existing' AND version=1").first();
    assert.equal(pin.upload_id,'legacy-upload');
    await harness.db.prepare("INSERT INTO registered_models(name,created_at,actor_id) VALUES ('new-event',3,'fixture')").run();
    assert.equal((await harness.db.prepare('SELECT count(*) n FROM hook_event_snapshots').first()).n,1);
  }
  console.log(`PASS ordered prototype migrations on ${populated ? 'populated upgrade' : 'fresh local D1'}`);
 } finally { await harness.dispose(); }
}
