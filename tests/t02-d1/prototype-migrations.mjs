import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {startBinding} from '../../scripts/t02-d1/binding.mjs';

const harness = await startBinding({mode:'local'});
const files = [
  'workers/core/schema.sql', 'workers/core/tracking.sql', 'workers/core/artifacts.sql',
  'workers/core/registry.sql', 'workers/core/migrations/0004_local_transactions.sql',
  'workers/core/migrations/0005_lineage.sql', 'workers/core/migrations/0006_storage_profiles.sql',
  'workers/core/migrations/0007_hook_receipts.sql', 'workers/core/migrations/0008_export_jobs.sql',
];
try {
  for (const path of files) {
    const sql = readFileSync(new URL('../../'+path, import.meta.url), 'utf8').replace(/^--.*$/gm, '');
    for (const statement of sql.match(/\s*CREATE TRIGGER[\s\S]*?\nEND;|[^;]+;/g) || []) {
      if (statement.trim()) await harness.db.prepare(statement).run();
    }
  }
  for (const table of ['hook_event_snapshots', 'hook_receipts', 'export_jobs']) {
    const result = await harness.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").bind(table).first();
    assert.equal(result?.name, table);
  }
  console.log('PASS ordered prototype migrations on a fresh local D1');
} finally { await harness.dispose(); }
