import { readJson } from './artifacts.mjs';

// PoC Registry supports only managed run directories and numeric version roots.
const prefix = '/api/2.0/mlflow/';
export const registryRoutes = new Set([
  'POST registered-models/create', 'GET registered-models/get', 'GET registered-models/search',
  'POST model-versions/create', 'GET model-versions/get',
  'GET model-versions/get-download-uri', 'POST registered-models/alias',
  'GET registered-models/alias',
].map(route => route.replace(' ', ` ${prefix}`)));

const failure = (status, error_code, message) => Response.json({ error_code, message }, { status });
const invalid = () => failure(400, 'INVALID_PARAMETER_VALUE', 'Invalid registry request');
const denied = () => failure(403, 'PERMISSION_DENIED', 'Permission denied');
const missing = () => failure(404, 'RESOURCE_DOES_NOT_EXIST', 'Model, version or source not found');
const validName = name => typeof name === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/.test(name);
const validAlias = alias => typeof alias === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(alias)
  && !/^(latest|v[0-9]+)$/i.test(alias);
const validVersion = value => ['number', 'string'].includes(typeof value)
  && /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value));

// Always check model authority in the statement that reads or commits state.
// Versions also require current permission to read the source experiment.
const modelScope = `EXISTS (SELECT 1 FROM credentials c JOIN model_permissions p ON p.credential_id=c.id
  WHERE c.digest=? AND c.revoked=0 AND c.expires_at>unixepoch() AND p.name=? AND p.action=?)`;
const sourceScope = `EXISTS (SELECT 1 FROM credentials c JOIN permissions p ON p.credential_id=c.id
  WHERE c.digest=? AND c.revoked=0 AND c.expires_at>unixepoch() AND p.experiment_id=r.experiment_id AND p.action='read')`;

function managedSource(source) {
  if (typeof source !== 'string' || source.length > 1024) return null;
  const match = /^(?:runs:|mlflow-artifacts:\/experiments\/([A-Za-z0-9_-]{1,128})\/runs)\/([A-Za-z0-9_-]{1,128})\/(.+)$/.exec(source);
  if (!match) return null;
  const [, experiment, run, tail] = match;
  if (experiment && !tail.startsWith('artifacts/')) return null;
  const directory = experiment ? tail.slice('artifacts/'.length) : tail;
  if (directory.split('/').some(part => !part || part === '.' || part === '..' || !/^[A-Za-z0-9_.-]+$/.test(part))) return null;
  return { run, experiment, directory };
}

// External references are returned to the authorized client for resolution.
// Restrict schemes and query fields so bearer credentials cannot be stored.
function externalSource(value) {
  if (typeof value !== 'string' || value.length > 1024 || /[\x00-\x20\x7f]/.test(value)) return null;
  try {
    const uri = new URL(value);
    if (!uri.hostname || uri.password || uri.hash || !uri.pathname || uri.pathname === '/') return null;
    const scheme = uri.protocol.slice(0, -1);
    const azureFs = ['abfs', 'abfss', 'wasbs'].includes(scheme);
    if (uri.username && (!azureFs || !/^[a-z0-9-]{3,63}$/.test(uri.username))) return null;
    if (azureFs && (!uri.username || !/\.(?:dfs|blob)\.core\.windows\.net$/.test(uri.hostname))) return null;
    const isProvider = ['s3', 'az', 'hf'].includes(scheme) || azureFs ||
      (scheme === 'https' && (uri.hostname === 'huggingface.co' || uri.hostname.endsWith('.blob.core.windows.net')));
    if (!isProvider || uri.port) return null;
    // The pinned S3 and Azure clients ignore query versions when reading bytes.
    if (uri.search) return null;
    return value;
  } catch { return null; }
}

function versionResponse(row) {
  return Response.json({ model_version: {
    name: row.name, version: String(row.version), source: row.source, run_id: row.run_id,
    creation_timestamp: row.created_at, last_updated_timestamp: row.created_at, status: 'READY',
  } });
}

const acceptedFields = {
  'registered-models/create': ['name'],
  'model-versions/create': ['name', 'source', 'run_id', 'model_id'],
  'registered-models/alias': ['name', 'alias', 'version'],
};

export async function registryRequest(request, db, digest, cursorKey) {
  const url = new URL(request.url);
  const path = url.pathname.slice(prefix.length);
  if (path === 'registered-models/search') return searchModels(url, db, digest, cursorKey);
  const write = request.method === 'POST';
  let body;
  try {
    body = write ? await readJson(request) : Object.fromEntries(url.searchParams);
  } catch { return invalid(); }
  if (!validName(body?.name)) return invalid();
  const { name, alias, version } = body;
  const scope = [digest, name, write ? 'write' : 'read'];
  if (write && Object.keys(body).some(key => !acceptedFields[path].includes(key))) return invalid();

  try {
    if (!await db.prepare(`SELECT 1 WHERE ${modelScope}`).bind(...scope).first()) return denied();
    if (path === 'registered-models/create' || path === 'registered-models/get') {
      const row = write
        ? await db.prepare(`INSERT INTO registered_models(name,created_at,actor_id) SELECT ?,?,(SELECT id FROM credentials WHERE digest=?) WHERE ${modelScope} RETURNING *`)
          .bind(name, Date.now(), digest, ...scope).first()
        : await db.prepare(`SELECT * FROM registered_models WHERE name=? AND ${modelScope}`)
          .bind(name, ...scope).first();
      if (!row) return write ? denied() : missing();
      return Response.json({ registered_model: { name, creation_timestamp: row.created_at, last_updated_timestamp: row.created_at } });
    }

    if (path === 'model-versions/create') {
      let source = managedSource(body.source);
      let modelId = null;
      if (typeof body.source === 'string' && body.source.startsWith('models:/')) {
        modelId = body.source.slice('models:/'.length);
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(modelId) || (body.model_id && body.model_id !== modelId)) return invalid();
        const model = await db.prepare(`SELECT lm.* FROM logged_models lm JOIN runs r ON r.run_id=lm.source_run_id WHERE lm.model_id=? AND ${sourceScope}`).bind(modelId,digest).first();
        if (!model) return missing();
        source = {run:model.source_run_id,experiment:model.experiment_id,directory:model.directory};
      } else if (body.model_id) {
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(body.model_id)) return invalid();
        const model = await db.prepare(`SELECT lm.* FROM logged_models lm JOIN runs r ON r.run_id=lm.source_run_id WHERE lm.model_id=? AND ${sourceScope}`).bind(body.model_id,digest).first();
        if (!model || !source || source.run !== model.source_run_id || source.directory !== model.directory) return invalid();
        modelId = body.model_id;
      }
      if (!source && !modelId && typeof body.source === 'string' && body.source.includes('?')) {
        return failure(400, 'INVALID_PARAMETER_VALUE', 'External source query parameters, including provider revisions, are unsupported by the pinned client');
      }
      const external = !source && !modelId && externalSource(body.source);
      if (external) {
        if (typeof body.run_id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(body.run_id)) return invalid();
        source = {run:body.run_id, directory:'external'};
      }
      if (!source || (body.run_id !== undefined && body.run_id !== source.run)) return invalid();
      const row = await db.prepare(`INSERT INTO model_versions(name, version, run_id, source, directory, created_at, actor_id${modelId ? ', model_id' : ''}${external ? ', source_kind' : ''})
        SELECT m.name, (SELECT coalesce(max(version),0)+1 FROM model_versions WHERE name=m.name), r.run_id, ?, ?, ?, (SELECT id FROM credentials WHERE digest=?)${modelId ? ', ?' : ''}${external ? ", 'external'" : ''}
        FROM registered_models m JOIN runs r ON r.run_id=?
        WHERE m.name=? AND r.experiment_id=coalesce(?,r.experiment_id) AND ${modelScope} AND ${sourceScope}
          ${modelId ? 'AND EXISTS (SELECT 1 FROM logged_models lm WHERE lm.model_id=? AND lm.source_run_id=r.run_id AND lm.directory=?)' : ''}
        RETURNING *`).bind(body.source, source.directory, Date.now(), digest, ...(modelId ? [modelId] : []), source.run, name,
          source.experiment ?? null, ...scope, digest, ...(modelId ? [modelId,source.directory] : [])).first();
      return row ? versionResponse(row) : missing();
    }

    const aliasRoute = path === 'registered-models/alias';
    if (aliasRoute && !validAlias(alias)) return invalid();
    if ((!aliasRoute || write) && !validVersion(version)) return invalid();
    const visible = `FROM model_versions v JOIN runs r ON r.run_id=v.run_id
      WHERE v.name=? AND ${modelScope} AND ${sourceScope}`;
    if (write) {
      const changed = await db.prepare(`INSERT INTO model_aliases(name,alias,version,actor_id)
        SELECT v.name,?,v.version,(SELECT id FROM credentials WHERE digest=?) ${visible} AND v.version=?
        ON CONFLICT(name,alias) DO UPDATE SET version=excluded.version,actor_id=excluded.actor_id`)
        .bind(alias, digest, name, ...scope, digest, Number(version)).run();
      return changed.meta.changes ? Response.json({}) : missing();
    }
    const target = aliasRoute
      ? '(SELECT version FROM model_aliases a WHERE a.name=v.name AND a.alias=?)'
      : '?';
    const row = await db.prepare(`SELECT v.* ${visible} AND v.version=${target}`)
      .bind(name, ...scope, digest, aliasRoute ? alias : Number(version)).first();
    if (!row) return missing();
    if (path === 'model-versions/get-download-uri') {
      return Response.json({ artifact_uri: row.source_kind === 'external' ? row.source : `mlflow-artifacts:/registry/${name}/${row.version}` });
    }
    return versionResponse(row);
  } catch (e) {
    if (path === 'registered-models/create' && String(e).includes('UNIQUE constraint failed')) {
      return failure(400, 'RESOURCE_ALREADY_EXISTS', 'Model already exists');
    }
    if (String(e).includes('empty model source')) return missing();
    if (String(e).includes('source purge pending')) return failure(409, 'INVALID_STATE', 'Source purge is pending');
    if (String(e).includes('invalid model directory')) return invalid();
    return failure(503, 'TEMPORARILY_UNAVAILABLE', 'Registry unavailable');
  }
}

// A cursor is bound to the credential and selected query. Current grants are
// rechecked in the query on every page, including after a grant withdrawal.
async function searchModels(url, db, digest, cursorKey) {
  const params = url.searchParams;
  if (['max_results','page_token','filter'].some(k => params.getAll(k).length > 1)) return invalid();
  // Current local Registry has no model tags, so the stock SDK's default
  // non-prompt predicate matches every model. Revisit before adding tags.
  if ([...params.keys()].some(k => !['max_results', 'page_token', 'filter'].includes(k)) || !['', "tag.`mlflow.prompt.is_prompt` != 'true'"].includes(params.get('filter') || '')) return invalid();
  const rawLimit = params.get('max_results') || '100';
  if (!/^[1-9][0-9]*$/.test(rawLimit) || +rawLimit > 1000) return invalid();
  const limit = +rawLimit;
  const filter = params.get('filter') || '';
  if (typeof cursorKey !== 'string' || !/^[0-9a-f]{64}$/.test(cursorKey)) return failure(503,'TEMPORARILY_UNAVAILABLE','Search unavailable');
  const keyBytes = Uint8Array.from(cursorKey.match(/../g), b => parseInt(b,16));
  const key = await crypto.subtle.importKey('raw', keyBytes, { name:'HMAC', hash:'SHA-256' }, false, ['sign','verify']);
  const signed = encoded => new TextEncoder().encode(encoded+'.'+digest);
  let after = '';
  if (params.has('page_token')) {
    try {
      const [encoded, mac, extra] = params.get('page_token').split('.');
      if (!encoded || !mac || extra || encoded.length > 512 || !/^[a-f0-9]{64}$/.test(mac)) return invalid();
      const valid = await crypto.subtle.verify('HMAC', key, Uint8Array.from(mac.match(/../g), b => parseInt(b,16)), signed(encoded));
      const cursor = JSON.parse(atob(encoded));
      if (!valid || cursor.limit !== limit || cursor.filter !== filter || !validName(cursor.after)) return invalid();
      after = cursor.after;
    } catch { return invalid(); }
  }
  try {
    const active = await db.prepare('SELECT 1 FROM credentials WHERE digest=? AND revoked=0 AND expires_at>unixepoch()').bind(digest).first();
    if (!active) return denied();
    const rows = (await db.prepare(`SELECT m.name,m.created_at FROM registered_models m
      JOIN model_permissions p ON p.name=m.name AND p.action='read'
      JOIN credentials c ON c.id=p.credential_id
      WHERE c.digest=? AND c.revoked=0 AND c.expires_at>unixepoch() AND m.name>?
      ORDER BY m.name LIMIT ?`).bind(digest,after,limit+1).all()).results;
    const page = rows.slice(0,limit).map(row => ({name:row.name,creation_timestamp:row.created_at,last_updated_timestamp:row.created_at}));
    const result = {registered_models:page};
    if (rows.length > limit) {
      const encoded = btoa(JSON.stringify({after:page.at(-1).name,limit,filter}));
      const mac = await crypto.subtle.sign('HMAC',key,signed(encoded));
      result.next_page_token = encoded+'.'+Array.from(new Uint8Array(mac),b=>b.toString(16).padStart(2,'0')).join('');
    }
    return Response.json(result, {headers:{'cache-control':'private, no-store'}});
  } catch { return failure(503,'TEMPORARILY_UNAVAILABLE','Registry unavailable'); }
}
