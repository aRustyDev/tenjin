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

// The event carries the snapshot that justified replacement. A delayed event
// must never claim a different expired generation or cross a pause/resume.
export async function claimScheduled(db, id, owner, now, ttl, expected) {
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(ttl) || ttl < 1 ||
      !expected || !Number.isSafeInteger(expected.version) || expected.version<0 ||
      !Number.isSafeInteger(expected.fence) || expected.fence<0) throw Error('invalid scheduled claim');
  const initial=expected.fence===0;
  if (initial ? owner!==id || expected.owner!==null :
      owner!==id+'-recovery-'+expected.fence || !expected.owner) throw Error('unexpected Workflow owner');
  const claimed=await db.prepare(`UPDATE export_jobs
    SET status='running', fence=fence+1, claim_owner=?, claim_expires=?
    WHERE id=? AND status=? AND fence=? AND claim_owner IS ?
      AND (claim_owner IS NULL OR claim_expires<=?)
      AND EXISTS (SELECT 1 FROM fixture_export_controls c
        WHERE c.job_id=export_jobs.id AND c.desired='running' AND c.version=?)
      AND NOT EXISTS (SELECT 1 FROM export_abandoned a WHERE a.job_id=export_jobs.id)
      AND NOT EXISTS (SELECT 1 FROM export_retention r
        WHERE r.job_id=export_jobs.id AND r.abandon_after<=?)`)
    .bind(owner,now+ttl,id,initial?'pending':'running',expected.fence,expected.owner,now,expected.version,now).run();
  return claimed.meta.changes===1 ? {fence:expected.fence+1} : null;
}
