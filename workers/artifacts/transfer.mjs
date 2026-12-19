import { observed } from '../observability.mjs';
import { verifyGrant } from './grant.mjs';

// PRIVATE service binding. STORAGE is an isolated local fixture until R2 is qualified.
export default {
  fetch: observed('transfer', 'fetch', async (request, env) => {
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
    // Select only a configured binding. A profile is covered by operationHash,
    // so it cannot be changed without a new Core-issued grant.
    try {
      const profile = command.operation?.profile;
      let storage;
      if (profile === undefined) storage = env.STORAGE;
      else if (profile === 'model-weights') storage = env.MODEL_WEIGHTS;
      else if (profile === 'run-artifacts') storage = env.RUN_ARTIFACTS;
      else return new Response(null, { status: 400 });
      if (!storage) return new Response(null, { status: 503 });
      return await storage.fetch(new Request('http://storage.internal/' + action, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(command.operation),
      }));
    } catch {
      return new Response(null, { status: 503 });
    }
  }),
};
