import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { reconcileArtifactPurge } from '../../workers/core/artifacts.mjs';

const [{path, identity, upload, signingKey}] = await once(process, 'message');
const db = new DatabaseSync(path);
try {
  const DB = {
    prepare(query) {
      const statement = db.prepare(query);
      return {bind: (...args) => ({
        first: async () => statement.get(...args) ?? null,
        run: async () => ({meta: {changes: Number(statement.run(...args).changes)}}),
      })};
    },
  };
  const GRANT_SIGNING_KEY = await crypto.subtle.importKey('jwk', signingKey, 'Ed25519', false, ['sign']);
  const TRANSFER = {
    async fetch(request) {
      const readback = once(process, 'message');
      process.send({type:'transfer', url:request.url, headers:[...request.headers], body:await request.text()});
      const [{status, body}] = await readback;
      return new Response(body || null, {status});
    },
  };
  const response = await reconcileArtifactPurge({
    DB, TRANSFER, PROFILE_ROUTING:'1', GRANT_SIGNING_KEY, GRANT_KEY_ID:'fixture',
  }, identity, upload);
  await new Promise((resolve, reject) => process.send({type:'result', status:response.status}, error => error ? reject(error) : resolve()));
} finally {
  db.close();
  process.disconnect();
}
