// A synthetic admission fixture. Durable, cross-isolate atomicity is unproven.
export function localJobs() {
  const jobs = new Map();
  return {
    admit({principal, requestId, bounds, fields, maxPages}) {
      const key = JSON.stringify([principal, requestId]);
      const request = JSON.stringify({bounds, fields, maxPages});
      const old = jobs.get(key);
      if (old) {
        if (old.request !== request) throw Error('request conflict');
        return old.job;
      }
      const job = {id: crypto.randomUUID(), principal, status:'pending', bounds, fields, maxPages};
      jobs.set(key, {request, job});
      return job;
    },
  };
}
