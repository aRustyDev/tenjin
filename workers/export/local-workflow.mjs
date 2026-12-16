// T06 preparation. The caller provides private state, read and object interfaces.
// This module has no deployed handler or Cloudflare bindings.
const encoder = new TextEncoder();
export const MAX_OBJECT_BYTES = 1024 * 1024;
function bounded(bytes) {
  if (bytes !== null && bytes.byteLength > MAX_OBJECT_BYTES) throw Error('export object too large');
  return bytes;
}
async function digest(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
}
async function storeImmutable(objects, key, bytes) {
  bounded(bytes);
  await objects.putIfAbsent(key, bytes);
  const existing = bounded(await objects.get(key));
  if (existing === null || await digest(existing) !== await digest(bytes)) throw Error('immutable object mismatch');
}
async function verify(objects, item) {
  const bytes = bounded(await objects.get(item.key));
  if (bytes === null || bytes.byteLength !== item.size || await digest(bytes) !== item.digest) throw Error('object verification failed');
  return bytes;
}

// No row data is returned to a Workflow checkpoint. Persist only references.
export async function runExport(jobId, {state, reader, objects, claim, clock}, hooks = {}) {
  const job = await state.get(jobId);
  if (!job) throw Error('job missing');
  if (job.status === 'ready') return {jobId, status: 'ready'};
  if (!claim || typeof claim.owner !== 'string' || !Number.isSafeInteger(claim.fence) || typeof clock !== 'function') throw Error('claim required');
  const assertClaim = () => state.assertClaim(jobId, claim.owner, claim.fence, clock());
  await assertClaim();
  let cursor = null;
  const chunks = [];
  for (let ordinal = 0; ; ordinal++) {
    if (ordinal >= job.maxPages) throw Error('page limit exceeded');
    await reader.authorize(job);
    await assertClaim();
    const doPage = async () => {
      await reader.authorize(job);
      await assertClaim();
      let saved = await state.getChunk(jobId, ordinal);
      let intent = await state.getIntent(jobId, ordinal);
      if (!intent && !saved) {
        const page = await reader.page(job, cursor);
        const bytes = encoder.encode(JSON.stringify(page.rows));
        const chunk = {version:1, jobId, fence:claim.fence, ordinal, bounds:job.bounds, fields:job.fields, cursor, next:page.next, rows:page.rows, rowsDigest:await digest(bytes)};
        const proposed = JSON.stringify(chunk);
        bounded(encoder.encode(proposed));
        intent = await state.putIntent(jobId,ordinal,proposed,claim.owner,claim.fence,clock());
        if (intent === null) {
          saved = await state.getChunk(jobId, ordinal);
          if (!saved) throw Error('chunk receipt missing');
        }
        await hooks.afterIntent?.(ordinal);
      }
      const intentChunk = intent ? JSON.parse(intent) : null;
      const key = saved?.key ?? `${jobId}/attempts/${intentChunk.fence}/chunks/${ordinal}`;
      let envelope = saved ? await verify(objects, saved) : bounded(await objects.get(key));
      let item;
      if (envelope === null) {
        await hooks.beforeChunkPut?.(ordinal);
        await assertClaim();
        await hooks.afterClaimBeforePut?.(ordinal);
        await objects.putIfAbsent(key, bounded(encoder.encode(intent)));
        await hooks.afterChunkPut?.(ordinal);
        envelope = bounded(await objects.get(key));
      }
      if (envelope === null) throw Error('chunk missing');
      if (intent && new TextDecoder().decode(envelope) !== intent) throw Error('intent mismatch');
      let chunk;
      try { chunk = JSON.parse(new TextDecoder().decode(envelope)); } catch { throw Error('object verification failed'); }
      if (chunk.version !== 1 || chunk.jobId !== jobId || chunk.fence !== (saved?.fence ?? intentChunk?.fence) || chunk.ordinal !== ordinal ||
          JSON.stringify(chunk.bounds) !== JSON.stringify(job.bounds) || JSON.stringify(chunk.fields) !== JSON.stringify(job.fields) ||
          JSON.stringify(chunk.cursor) !== JSON.stringify(cursor) || !Array.isArray(chunk.rows) || !Object.hasOwn(chunk, 'next') ||
          chunk.rowsDigest !== await digest(encoder.encode(JSON.stringify(chunk.rows)))) throw Error('object verification failed');
      item = {key, fence:chunk.fence, cursor, size:envelope.byteLength, digest:await digest(envelope), count:chunk.rows.length, next:chunk.next};
      await verify(objects, item);
      await assertClaim();
      if (saved && JSON.stringify(saved) !== JSON.stringify(item)) throw Error('chunk receipt mismatch');
      if (!saved) await state.commitChunk(jobId,ordinal,item,claim.owner,claim.fence,clock());
      return item;
    };
    const item = hooks.pageStep ? await hooks.pageStep(ordinal, doPage) : await doPage();
    // A cached Workflow checkpoint is a hint, not authority. Recheck current
    // access, lease, committed receipt and exact object before using it.
    await reader.authorize(job);
    await assertClaim();
    const confirmed = await state.getChunk(jobId, ordinal);
    if (!confirmed || JSON.stringify(confirmed)!==JSON.stringify(item) || JSON.stringify(item.cursor)!==JSON.stringify(cursor)) throw Error('chunk receipt mismatch');
    await verify(objects, item);
    chunks.push(item);
    await hooks.afterChunk?.(ordinal);
    cursor = item.next;
    if (cursor === null) break;
  }
  const manifest = {version: 1, jobId, bounds: job.bounds, fields: job.fields, chunks};
  const bytes = encoder.encode(JSON.stringify(manifest));
  const entry = {key: `${jobId}/attempts/${claim.fence}/manifest`, size: bytes.byteLength, digest: await digest(bytes)};
  const checkObjects = async () => {
    await verify(objects, entry);
    for (let ordinal=0; ordinal<chunks.length; ordinal++) {
      const saved=await state.getChunk(jobId,ordinal);
      if (!saved || JSON.stringify(saved)!==JSON.stringify(chunks[ordinal])) throw Error('chunk receipt mismatch');
      await verify(objects, chunks[ordinal]);
    }
    await reader.authorize(job);
  };
  const finalize = async () => {
    await reader.authorize(job);
    const current=await state.get(jobId);
    if (current?.status==='ready') {
      if (JSON.stringify(current.manifest)!==JSON.stringify(entry)) throw Error('manifest mismatch');
    } else await assertClaim();
    await storeImmutable(objects, entry.key, bytes);
    await checkObjects();
    await hooks.beforeReady?.();
    await checkObjects();
    await hooks.beforeReadyCas?.();
    await state.markReady(jobId, entry, claim.owner, claim.fence, clock());
    await hooks.afterReady?.();
    return entry;
  };
  const finalized=hooks.finalStep ? await hooks.finalStep(finalize) : await finalize();
  if (JSON.stringify(finalized)!==JSON.stringify(entry)) throw Error('manifest mismatch');
  const committed=await state.get(jobId);
  if (committed?.status!=='ready' || JSON.stringify(committed.manifest)!==JSON.stringify(entry)) throw Error('ready receipt mismatch');
  await checkObjects();
  return {jobId, status: 'ready', manifest: entry};
}

export async function downloadExport(jobId, actor, {state, reader, objects}) {
  const job = await state.get(jobId);
  if (!job || job.status !== 'ready') throw Error('export unavailable');
  await reader.authorize(job, actor);
  const manifestBytes = await verify(objects, job.manifest);
  const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
  if (manifest.jobId !== jobId || manifest.version !== 1 || !Array.isArray(manifest.chunks)) throw Error('invalid manifest');
  const parts = [];
  for (const item of manifest.chunks) {
    const envelope = JSON.parse(new TextDecoder().decode(await verify(objects, item)));
    parts.push(encoder.encode(JSON.stringify(envelope.rows)));
  }
  return parts;
}

// Preflight the entire manifest before making bytes available, then recheck
// authority and object integrity on each pull. The caller owns the response.
export async function streamExport(jobId, actor, {state, reader, objects}) {
  const job = await state.get(jobId);
  if (!job || job.status !== 'ready') throw Error('export unavailable');
  await reader.authorize(job, actor);
  const manifestBytes = await verify(objects, job.manifest);
  await reader.authorize(job, actor);
  const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
  if (manifest.jobId !== jobId || manifest.version !== 1 || !Array.isArray(manifest.chunks)) throw Error('invalid manifest');
  for (const item of manifest.chunks) {
    await verify(objects, item);
    await reader.authorize(job, actor);
  }
  await reader.authorize(job, actor);
  let index = 0, emitted = false, opened = false;
  return new ReadableStream({
    async pull(controller) {
      try {
        await reader.authorize(job, actor);
        if (!opened) { opened = true; controller.enqueue(encoder.encode('[')); return; }
        while (index < manifest.chunks.length) {
          const bytes = await verify(objects, manifest.chunks[index++]);
          await reader.authorize(job, actor);
          const envelope = JSON.parse(new TextDecoder().decode(bytes));
          if (!Array.isArray(envelope.rows)) throw Error('invalid chunk');
          if (!envelope.rows.length) continue;
          const part = JSON.stringify(envelope.rows).slice(1,-1);
          controller.enqueue(encoder.encode((emitted ? ',' : '') + part));
          emitted = true;
          return;
        }
        controller.enqueue(encoder.encode(']'));
        controller.close();
      } catch (error) { controller.error(error); }
    },
  }, {highWaterMark:0});
}
