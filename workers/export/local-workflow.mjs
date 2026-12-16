// T06 preparation. The caller provides private state, read and object interfaces.
// This module has no deployed handler or Cloudflare bindings.
const encoder = new TextEncoder();
async function digest(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
}
async function storeImmutable(objects, key, bytes) {
  const existing = await objects.get(key);
  if (existing !== null) {
    if (await digest(existing) !== await digest(bytes)) throw Error('immutable object mismatch');
  } else await objects.put(key, bytes);
}
async function verify(objects, item) {
  const bytes = await objects.get(item.key);
  if (bytes === null || bytes.byteLength !== item.size || await digest(bytes) !== item.digest) throw Error('object verification failed');
  return bytes;
}

// No row data is returned to a Workflow checkpoint. Persist only references.
export async function runExport(jobId, {state, reader, objects}, hooks = {}) {
  const job = await state.get(jobId);
  if (!job) throw Error('job missing');
  if (job.status === 'ready') return {jobId, status: 'ready'};
  let cursor = null;
  const chunks = [];
  for (let ordinal = 0; ; ordinal++) {
    if (ordinal >= job.maxPages) throw Error('page limit exceeded');
    await reader.authorize(job);
    const key = `${jobId}/chunks/${ordinal}`;
    const metadataKey = `${key}.meta`;
    const metadata = await objects.get(metadataKey);
    let item;
    if (metadata !== null) {
      item = JSON.parse(new TextDecoder().decode(metadata));
      if (item.key !== key || item.cursor !== cursor) throw Error('chunk metadata mismatch');
    } else {
      // The reader also checks current initiating authority for each new page.
      const page = await reader.page(job, cursor);
      const bytes = encoder.encode(JSON.stringify(page.rows));
      item = {key, cursor, size: bytes.byteLength, digest: await digest(bytes), count: page.rows.length, next: page.next};
      await storeImmutable(objects, key, bytes);
      await storeImmutable(objects, metadataKey, encoder.encode(JSON.stringify(item)));
    }
    await verify(objects, item);
    chunks.push(item);
    await hooks.afterChunk?.(ordinal);
    cursor = item.next;
    if (cursor === null) break;
  }
  const manifest = {version: 1, jobId, bounds: job.bounds, fields: job.fields, chunks};
  const bytes = encoder.encode(JSON.stringify(manifest));
  const entry = {key: `${jobId}/manifest`, size: bytes.byteLength, digest: await digest(bytes)};
  await storeImmutable(objects, entry.key, bytes);
  await verify(objects, entry);
  for (const item of chunks) await verify(objects, item);
  await reader.authorize(job);
  await hooks.beforeReady?.();
  await verify(objects, entry);
  for (const item of chunks) await verify(objects, item);
  await reader.authorize(job);
  await state.markReady(jobId, entry);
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
  for (const item of manifest.chunks) parts.push(await verify(objects, item));
  return parts;
}
