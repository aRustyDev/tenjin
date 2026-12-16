import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand,
  GetObjectCommand, HeadObjectCommand, S3Client, UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

// This handler is a private service binding. Core authorizes every operation before Transfer calls it.
export default {
  async fetch(request, env) {
    if (request.method !== 'POST') return new Response(null, { status: 404 });
    let operation;
    try { operation = await request.json(); } catch { return new Response(null, { status: 400 }); }
    const action = new URL(request.url).pathname.slice(1);
    const { key, uploadId, providerUploadId, numParts, parts } = operation;
    if (typeof key !== 'string' || !/^generations\/[A-Za-z0-9-]+$/.test(key)) return new Response(null, { status: 400 });
    if (!env.R2_BUCKET || !env.R2_ENDPOINT || !env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY) return new Response(null, { status: 503 });
    const ttl = Number(env.R2_URL_TTL_SECONDS || 60);
    if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > 60) return new Response(null, { status: 503 });
    const client = new S3Client({
      region: 'auto', endpoint: env.R2_ENDPOINT, forcePathStyle: true,
      credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY },
      maxAttempts: 1,
    });
    const common = { Bucket: env.R2_BUCKET, Key: key };
    try {
      if (action === 'create') {
        if (typeof uploadId !== 'string' || operation.writeId !== uploadId) return new Response(null, { status: 400 });
        const result = await client.send(new CreateMultipartUploadCommand({ ...common, Metadata: { 'write-id': uploadId } }));
        if (!result.UploadId) throw new Error('Missing provider upload ID');
        return Response.json({ providerUploadId: result.UploadId });
      }
      if (action === 'issue') {
        if (!providerUploadId || !Number.isSafeInteger(numParts) || numParts < 1 || numParts > 10000) return new Response(null, { status: 400 });
        const credentials = await Promise.all(Array.from({ length: numParts }, async (_, index) => ({
          part_number: index + 1,
          url: await getSignedUrl(client, new UploadPartCommand({ ...common, UploadId: providerUploadId, PartNumber: index + 1 }), { expiresIn: ttl }),
          headers: {},
        })));
        return Response.json({ credentials });
      }
      if (action === 'complete') {
        if (!providerUploadId || !Array.isArray(parts) || !parts.length || parts.some((part, i) => part.part_number !== i + 1 || typeof part.etag !== 'string' || !part.etag)) return new Response(null, { status: 400 });
        const result = await client.send(new CompleteMultipartUploadCommand({ ...common, UploadId: providerUploadId,
          IfNoneMatch: '*', MultipartUpload: { Parts: parts.map(part => ({ PartNumber: part.part_number, ETag: part.etag })) } }));
        // Head supplies object size and identity after completion.
        const head = await client.send(new HeadObjectCommand(common));
        if (!result || head.Metadata?.['write-id'] !== uploadId) throw new Error('Completion identity mismatch');
        return Response.json({ size: head.ContentLength });
      }
      if (action === 'abort') {
        if (!providerUploadId) return new Response(null, { status: 400 });
        await client.send(new AbortMultipartUploadCommand({ ...common, UploadId: providerUploadId }));
        return Response.json({});
      }
      if (action === 'inspect') {
        try {
          const head = await client.send(new HeadObjectCommand(common));
          if (head.Metadata?.['write-id'] !== uploadId) return Response.json({ state: 'unknown' });
          return Response.json({ state: 'complete', writeId: head.Metadata['write-id'], size: head.ContentLength });
        } catch (error) {
          if (error.$metadata?.httpStatusCode === 404) return Response.json({ state: 'unknown' });
          throw error;
        }
      }
      if (action === 'download') {
        const url = await getSignedUrl(client, new GetObjectCommand({ ...common, ResponseContentDisposition: 'attachment' }), { expiresIn: ttl });
        // No size until ranged downloads and immutable snapshot renewal are qualified.
        return Response.json({ url, headers: {} });
      }
      return new Response(null, { status: 404 });
    } catch {
      // S3 errors can contain the bucket, key or credential-bearing request; do not expose them.
      return new Response(null, { status: 503 });
    }
  },
};
