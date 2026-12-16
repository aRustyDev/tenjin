import { createServer } from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';

// Local test fixture with its own byte origin and ephemeral signing secret.
export async function startStorage() {
  const uploads = new Map();
  const objects = new Map();
  const metadata = new Map();
  const secret = crypto.getRandomValues(new Uint8Array(32));
  let clockOffset = 0;
  const now = () => Date.now() + clockOffset;
  const mac = text => createHmac('sha256', secret).update(text).digest('hex');
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const expires = Number(url.searchParams.get('expires'));
    const signed = `${request.method}\n${url.pathname}\n${expires}`;
    const expected = Buffer.from(mac(signed));
    const supplied = Buffer.from(url.searchParams.get('signature') || '');
    if (expires <= now() || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      response.writeHead(403).end(); return;
    }
    const pieces = url.pathname.split('/').filter(Boolean);
    if (request.method === 'PUT' && pieces.length === 3 && pieces[0] === 'part') {
      const upload = uploads.get(pieces[1]);
      const part = Number(pieces[2]);
      if (!upload || !Number.isSafeInteger(part) || part < 1 || part > upload.numParts) { response.writeHead(404).end(); return; }
      if (request.headers['x-fixture-interrupt'] === '1') { request.destroy(); return; }
      const chunks = [];
      try {
        for await (const chunk of request) chunks.push(chunk);
      } catch {
        response.destroy();
        return;
      }
      const data = Buffer.concat(chunks);
      const etag = createHmac('sha256', secret).update(data).digest('hex');
      upload.parts.set(part, { data, etag });
      response.writeHead(200, { ETag: etag }).end(); return;
    }
    if (request.method === 'GET' && pieces[0] === 'object' && pieces.length === 2) {
      const data = objects.get(pieces[1]);
      if (!data) { response.writeHead(404).end(); return; }
      response.writeHead(200, { 'content-length': data.length, 'content-disposition': 'attachment' }).end(data); return;
    }
    response.writeHead(404).end();
  });
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).on('error', reject));
  const base = `http://127.0.0.1:${server.address().port}`;
  const url = (method, path) => {
    const expires = now() + 60000;
    const signature = mac(`${method}\n${path}\n${expires}`);
    return `${base}${path}?expires=${expires}&signature=${signature}`;
  };
  const binding = { async fetch(request) {
    const action = new URL(request.url).pathname.slice(1);
    const operation = await request.json();
    if (action === 'create') {
      uploads.set(operation.uploadId, { key: operation.key, numParts: operation.numParts, parts: new Map(), writeId: operation.writeId });
      return Response.json({ providerUploadId: operation.uploadId });
    }
    if (action === 'issue') {
      const upload = uploads.get(operation.uploadId);
      if (!upload || upload.key !== operation.key || upload.numParts !== operation.numParts) return new Response(null, { status: 404 });
      return Response.json({ credentials: Array.from({ length: upload.numParts }, (_, index) => ({ part_number: index + 1, url: url('PUT', `/part/${operation.uploadId}/${index + 1}`), headers: {} })) });
    }
    if (action === 'complete') {
      const upload = uploads.get(operation.uploadId);
      if (!upload || upload.key !== operation.key || operation.parts.length !== upload.numParts) return new Response(null, { status: 409 });
      const parts = operation.parts.map(part => upload.parts.get(part.part_number));
      if (parts.some((part, index) => !part || part.etag !== operation.parts[index].etag)) return new Response(null, { status: 409 });
      const data = Buffer.concat(parts.map(part => part.data));
      objects.set(operation.key.split('/').at(-1), data);
      metadata.set(operation.key, { writeId: upload.writeId, size: data.length });
      uploads.delete(operation.uploadId);
      return Response.json({ size: data.length });
    }
    if (action === 'abort') {
      const upload = uploads.get(operation.uploadId);
      if (!upload || upload.key !== operation.key) return new Response(null, { status: 409 });
      uploads.delete(operation.uploadId);
      return Response.json({});
    }
    if (action === 'inspect') {
      const item = metadata.get(operation.key);
      return Response.json(item ? { state: 'complete', ...item } : { state: 'unknown' });
    }
    if (action === 'conditional-purge') {
      if (operation.protocol !== 'conditional-delete-v1') return new Response(null, { status: 400 });
      const item = metadata.get(operation.key);
      const id = operation.key.split('/').at(-1);
      if (!item && !objects.has(id)) return Response.json({state:'absent'});
      if (!item || !objects.has(id) || item.writeId !== operation.uploadId) return Response.json({state:'mismatch'});
      objects.delete(id);
      metadata.delete(operation.key);
      return Response.json({state:'deleted'});
    }
    if (action === 'download') {
      const id = operation.key.split('/').at(-1);
      if (!objects.has(id)) return new Response(null, { status: 404 });
      // Leave size absent so the SDK uses a plain GET, not byte-range parallel downloads.
      return Response.json({ url: url('GET', `/object/${id}`), headers: {} });
    }
    return new Response(null, { status: 404 });
  } };
  return { binding, uploads, objects, replaceWriteId: (key, writeId) => { const item = metadata.get(key); if (item) item.writeId = writeId; }, advance: milliseconds => { clockOffset += milliseconds; }, close: () => new Promise(resolve => server.close(resolve)) };
}
