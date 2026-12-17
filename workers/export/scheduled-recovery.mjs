// Private, local orchestration. The supplied start operation must inspect an
// ambiguous existing Workflow instance and resume the same job idempotently.
// No Cron binding or object deletion is enabled by this module.
export async function scheduledRecovery({state, principal, now, limit, start}) {
  if (typeof start !== 'function') throw Error('start required');
  const abandoned = await state.abandonExpired(principal, now, limit);
  const jobs = await state.recoverable(principal, now, limit);
  let failed = 0;
  for (const id of jobs) {
    try { await start(id); } catch { failed++; }
  }
  return {abandoned, attempted: jobs.length, failed};
}
