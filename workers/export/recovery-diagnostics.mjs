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
    async set(jobId, expectedVersion, desired) {
      if (!jobId || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || !['running','paused'].includes(desired)) throw Error('invalid control');
      const result = await db.prepare('UPDATE fixture_export_controls SET desired=?,version=version+1 WHERE job_id=? AND version=?').bind(desired,jobId,expectedVersion).run();
      return result.meta.changes === 1;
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
