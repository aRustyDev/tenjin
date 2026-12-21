// Local orchestration for a single authorized export scope. The ledger and
// control journal, not a Workflow status snapshot, authorize each claim.
export async function reconcileExport({id, state, controls, workflows, now}) {
  const control = await controls.get(id);
  if (control?.desired !== 'running') return 'paused-or-missing';
  const job = await state.get(id);
  if (!job) return 'missing';
  if (job.status === 'pending') {
    const params = {jobId:id, expected:{owner:null, fence:0, version:control.version}};
    try { await workflows.create({id, params}); }
    catch { const existing = await workflows.get(id); await existing.status(); }
    return 'initial';
  }
  if (job.status !== 'running' || !Number.isSafeInteger(job.claimExpires) || job.claimExpires > now ||
      !Number.isSafeInteger(job.fence) || job.fence < 1 || typeof job.claimOwner !== 'string') return 'ineligible';
  if (job.claimOwner !== id) {
    const prefix = id+'-recovery-';
    const generation = Number(job.claimOwner.slice(prefix.length));
    if (!Number.isSafeInteger(generation) || generation < 1 || generation >= job.fence || job.claimOwner !== prefix+generation) return 'unknown-holder';
  }
  const holder = await workflows.get(job.claimOwner);
  const {status} = await holder.status();
  const resumed = status === 'paused' && job.claimExpires === 0 && control.version > 0;
  if (!resumed && !['running','errored','terminated'].includes(status)) return 'unknown-status';
  const replacement = id+'-recovery-'+job.fence;
  const expected = {owner:job.claimOwner, fence:job.fence, version:control.version};
  try { await workflows.create({id:replacement, params:{jobId:id, expected}}); }
  catch { const existing = await workflows.get(replacement); await existing.status(); }
  return 'replacement';
}

// The supplied CAS rechecks authority within the same D1 statement. Pausing a
// runtime instance after this commit could target a superseded holder; durable
// intent and the revoked ledger fence are the control, not runtime pause.
export async function controlExport({request, id, controls, digest, now}) {
  if (!digest) return new Response(null,{status:404});
  const desired = new URL(request.url).searchParams.get('desired');
  const versionText = /^"(0|[1-9][0-9]*)"$/.exec(request.headers.get('if-match') ?? '')?.[1];
  if (!['paused','running'].includes(desired) || versionText === undefined || !Number.isSafeInteger(Number(versionText))) return new Response('version and desired state required',{status:400});
  const version = Number(versionText);
  if (!await controls.setAuthorized(id,version,desired,digest,now)) return new Response('stale or unauthorized control',{status:409});
  return Response.json({desired,version:version+1});
}
