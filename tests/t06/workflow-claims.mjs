// Local D1 fixture only. A runtime status read cannot serialize a pause with a
// replacement. The pause and the revocation of its active fence commit together.
export async function installControls(db) {
  await db.batch([
    db.prepare(`CREATE TABLE fixture_export_controls(
      job_id TEXT PRIMARY KEY REFERENCES export_jobs(id),
      desired TEXT NOT NULL CHECK(desired IN ('running','paused')),
      version INTEGER NOT NULL CHECK(version>=0))`),
    db.prepare(`CREATE TRIGGER fixture_pause AFTER UPDATE OF desired ON fixture_export_controls
      WHEN NEW.desired='paused' AND OLD.desired='running'
      BEGIN
        UPDATE export_jobs SET fence=fence+1,claim_expires=0
          WHERE id=NEW.job_id AND status='running';
      END`),
    db.prepare('CREATE TABLE fixture_barrier(job_id TEXT PRIMARY KEY,phase TEXT NOT NULL)'),
    db.prepare('CREATE TABLE fixture_ready(job_id TEXT PRIMARY KEY)'),
    db.prepare(`CREATE TRIGGER fixture_ready_count AFTER UPDATE OF status ON export_jobs
      WHEN OLD.status<>'ready' AND NEW.status='ready'
      BEGIN INSERT INTO fixture_ready VALUES(NEW.id); END`),
  ]);
}

export {claimScheduled} from '../../workers/core/export-claims.mjs';
