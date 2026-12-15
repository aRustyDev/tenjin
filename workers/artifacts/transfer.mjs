import { verifyGrant } from './grant.mjs';

// PRIVATE service binding. STORAGE is an isolated local fixture until R2 is qualified.
export default {
  async fetch(request, env) {
    if (request.method !== 'POST') return new Response(null, { status: 404 });
    let command;
    try { command = await request.json(); } catch { return new Response(null, { status: 400 }); }
    const { grant, action, resource } = command;
    if (typeof grant !== 'string' || typeof action !== 'string' || typeof resource !== 'string') {
      return new Response(null, { status: 400 });
    }
    const claims = await verifyGrant(grant, env.GRANT_VERIFY_KEY, {
      issuer: 'tenjin-core', keyId: env.GRANT_KEY_ID, audience: 'artifact-transfer', action, resource,
    });
    const operationHash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(JSON.stringify(command.operation))))).map(byte => byte.toString(16).padStart(2, '0')).join('');
    if (!claims || claims.operationHash !== operationHash) return new Response(null, { status: 403 });
    // The storage interface is controlled by the fixture, never a caller-supplied URL.
    try {
      return await env.STORAGE.fetch(new Request('http://storage.internal/' + action, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(command.operation),
      }));
    } catch {
      return new Response(null, { status: 503 });
    }
  },
};
