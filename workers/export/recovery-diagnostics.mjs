import {exportAuthority} from '../core/export-authority.mjs';
// Local fixture only. This journal records operator intent; it does not control
// a Workflow or fence its ledger. Callers must authenticate before using it.
export function recoveryDiagnostics(db) {
  return {
    async get(jobId) {
      const row = await db.prepare('SELECT desired,version FROM fixture_export_controls WHERE job_id=?').bind(jobId).first();
      return row ? {desired:row.desired, version:row.version} : null;
    },
    async create(jobId) {
      if (!jobId) throw Error('job required');
      const result = await db.prepare("INSERT OR IGNORE INTO fixture_export_controls(job_id,desired,version) VALUES (?,'running',0)").bind(jobId).run();
      return result.meta.changes === 1;
    },
    async setAuthorized(jobId, expectedVersion, desired, digest, now) {
      if (!jobId || typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest) || !Number.isSafeInteger(now) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || !['running','paused'].includes(desired)) throw Error('invalid control');
      // D1 change counts can include the trigger that invalidates the lease.
      // Only the control row itself establishes that this version won.
      const result = await db.prepare(`UPDATE fixture_export_controls SET desired=?,version=version+1
        WHERE job_id=? AND version=? AND desired<>? AND EXISTS (
          SELECT 1 FROM export_jobs j JOIN credentials c ON c.id=j.principal
          WHERE j.id=fixture_export_controls.job_id AND c.digest=? AND ${exportAuthority}
        ) RETURNING version`).bind(desired,jobId,expectedVersion,desired,digest,now).first();
      return result?.version === expectedVersion+1;
    },
  };
}

// Classification is deliberately read-only. A running instance can be slow,
// waiting for a retry, or stalled, and a stale snapshot is not authority to
// pause, resume, restart, or take over a Workflow.
export function diagnoseRecovery({control, job, workflow, now}) {
  if (!Number.isSafeInteger(now) || !control || !['running','paused'].includes(control.desired) || !Number.isSafeInteger(control.version) || !job || !workflow || typeof workflow.status !== 'string') throw Error('invalid diagnostic snapshot');
  if (control.desired === 'paused') return 'operator-paused';
  if (job.status === 'ready') return 'ready';
  if (workflow.status === 'paused') return 'runtime-paused';
  if (workflow.status === 'running') {
    if (job.status !== 'running' || typeof job.claimOwner !== 'string' || !job.claimOwner.trim() || !Number.isSafeInteger(job.claimExpires) || job.claimExpires < 0) return 'unknown-review';
    return job.claimExpires > now ? 'running-active-lease' : 'running-expired-lease';
  }
  if (['errored','terminated'].includes(workflow.status)) return 'terminal-review';
  return 'unknown-review';
}
