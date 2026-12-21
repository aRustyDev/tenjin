import { readJson } from './artifacts.mjs';

// The local Prototype adds scoped Registry writes with migration 0017.
const prefix = '/api/2.0/mlflow/';
const mutations = new Map([
  ['POST registered-models/rename', ['registered_model.renamed','new_name']],
  ['PATCH registered-models/update', ['registered_model.updated','description']],
  ['DELETE registered-models/delete', ['registered_model.deleted']],
  ['POST registered-models/set-tag', ['registered_model_tag.set','key','value']],
  ['DELETE registered-models/delete-tag', ['registered_model_tag.deleted','key']],
  ['PATCH model-versions/update', ['model_version.updated','version','description']],
  ['DELETE model-versions/delete', ['model_version.deleted','version']],
  ['POST model-versions/set-tag', ['model_version_tag.set','version','key','value']],
  ['DELETE model-versions/delete-tag', ['model_version_tag.deleted','version','key']],
  ['DELETE registered-models/alias', ['model_version_alias.deleted','alias']],
]);
export const registryRoutes = new Set([
  ...mutations.keys(), 'GET model-versions/search',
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

function metadata(row) {
  const result={creation_timestamp:row.created_at,last_updated_timestamp:row.updated_at ?? row.created_at};
  if (row.description != null) result.description=row.description;
  if (row.tags) result.tags=Object.entries(JSON.parse(row.tags)).map(([key,value])=>({key,value}));
  return result;
}

function versionEntity(row) {
  return {
    name: row.name, version: String(row.version), source: row.source, run_id: row.run_id,
    ...metadata(row), status: 'READY', ...(row.aliases ? {aliases:JSON.parse(row.aliases)} : {}),
  };
}
const versionResponse = row => Response.json({model_version:versionEntity(row)});
const versionColumns = `v.*, (SELECT json_group_array(alias) FROM model_aliases a
  WHERE a.name=v.name AND a.version=v.version) AS aliases`;

async function mutate(db,digest,body,[action,...fields]) {
  const {name,version,key,alias,new_name,description,value}=body;
  if (Object.keys(body).some(field=>field!=='name' && !fields.includes(field)) ||
      (fields.includes('version') && !validVersion(version)) ||
      (fields.includes('alias') && !validAlias(alias)) ||
      (fields.includes('new_name') && !validName(new_name)) ||
      (fields.includes('description') && (typeof description!=='string' || description.length>16384)) ||
      (fields.includes('key') && (typeof key!=='string' || !/^[a-zA-Z0-9_./ :_-]{1,250}$/.test(key) ||
        key.startsWith('mlflow.prompt.') || key.split('/').some(part=>!part || part==='.' || part==='..'))) ||
      (fields.includes('value') && (typeof value!=='string' || value.length>16384))) return invalid();
  const rename=action==='registered_model.renamed';
  const snapshot=rename || action==='registered_model.updated' || action==='model_version.updated';
  const args=[crypto.randomUUID(),action,name,version==null?null:Number(version),key ?? alias ?? null,
    new_name ?? description ?? value ?? null,Date.now(),digest,digest,name,'write'];
  // An update returns persisted fields, including tags and alias membership.
  // A write-only grant must neither expose those fields nor mutate on denial.
  const grants=[modelScope];
  if (snapshot) {grants.push(modelScope);args.push(digest,name,'read');}
  if (rename) {
    grants.push(modelScope,modelScope);
    args.push(digest,new_name,'write',digest,new_name,'read');
  }
  const command=db.prepare(`INSERT INTO registry_command(id,actor,action,name,version,k,value,at)
    SELECT ?,id,?,?,?,?,?,? FROM credentials WHERE digest=? AND ${grants.join(' AND ')} RETURNING id`).bind(...args);
  // Keep mutation and its response snapshot in one D1 transaction. Grants
  // must still hold when the command is inserted, including both rename names.
  const statements=[command];
  if (rename || action==='registered_model.updated') {
    const target=new_name ?? name;
    statements.push(db.prepare(`SELECT * FROM registered_models WHERE name=? AND ${modelScope}`)
      .bind(target,digest,target,'read'));
  } else if (action==='model_version.updated') {
    statements.push(db.prepare(`SELECT ${versionColumns} FROM model_versions v JOIN runs r ON r.run_id=v.run_id
      WHERE v.name=? AND v.version=? AND ${modelScope} AND ${sourceScope}`).bind(name,Number(version),digest,name,'read',digest));
  }
  const [write,read]=await db.batch(statements);
  if (!write.results.length) return denied();
  if (!read) return Response.json({});
  const row=read.results[0];
  if (!row) return missing();
  return version==null ? Response.json({registered_model:{name:row.name,...metadata(row)}}) : versionResponse(row);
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
  if (path === 'model-versions/search') return searchVersions(url, db, digest, cursorKey);
  const write = request.method !== 'GET';
  let body;
  try {
    body = write ? await readJson(request) : Object.fromEntries(url.searchParams);
  } catch { return invalid(); }
  if (!validName(body?.name)) return invalid();
  const { name, alias, version } = body;
  const scope = [digest, name, write ? 'write' : 'read'];
  const mutation=mutations.get(request.method+' '+path);
  if (write && !mutation && Object.keys(body).some(key => !acceptedFields[path].includes(key))) return invalid();

  try {
    if (!await db.prepare(`SELECT 1 WHERE ${modelScope}`).bind(...scope).first()) return denied();
    if (mutation) return await mutate(db,digest,body,mutation);
    if (path === 'registered-models/create' || path === 'registered-models/get') {
      const row = write
        ? await db.prepare(`INSERT INTO registered_models(name,created_at,actor_id) SELECT ?,?,(SELECT id FROM credentials WHERE digest=?) WHERE ${modelScope} RETURNING *`)
          .bind(name, Date.now(), digest, ...scope).first()
        : await db.prepare(`SELECT * FROM registered_models WHERE name=? AND ${modelScope}`)
          .bind(name, ...scope).first();
      if (!row) return write ? denied() : missing();
      return Response.json({registered_model:{name,...metadata(row)}});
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
      const migrated=await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='registry_version_floor'").bind().first();
      const next=migrated
        ? '(SELECT coalesce((SELECT last_version FROM registry_version_floor WHERE name=m.name),0)+1)'
        : '(SELECT coalesce(max(version),0)+1 FROM model_versions WHERE name=m.name)';
      const row = await db.prepare(`INSERT INTO model_versions(name, version, run_id, source, directory, created_at, actor_id${modelId ? ', model_id' : ''}${external ? ', source_kind' : ''})
        SELECT m.name, ${next}, r.run_id, ?, ?, ?, (SELECT id FROM credentials WHERE digest=?)${modelId ? ', ?' : ''}${external ? ", 'external'" : ''}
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
        AND NOT EXISTS (SELECT 1 FROM model_aliases previous
          JOIN model_versions old_version ON old_version.name=previous.name AND old_version.version=previous.version
          JOIN runs old_run ON old_run.run_id=old_version.run_id
          WHERE previous.name=v.name AND previous.alias=? AND NOT EXISTS (
            SELECT 1 FROM credentials c JOIN permissions p ON p.credential_id=c.id
            WHERE c.digest=? AND c.revoked=0 AND c.expires_at>unixepoch()
              AND p.experiment_id=old_run.experiment_id AND p.action='read'))
        ON CONFLICT(name,alias) DO UPDATE SET version=excluded.version,actor_id=excluded.actor_id`)
        .bind(alias, digest, name, ...scope, digest, Number(version), alias, digest).run();
      return changed.meta.changes ? Response.json({}) : missing();
    }
    const target = aliasRoute
      ? '(SELECT version FROM model_aliases a WHERE a.name=v.name AND a.alias=?)'
      : '?';
    const row = await db.prepare(`SELECT ${versionColumns} ${visible} AND v.version=${target}`)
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
    if (/empty model source|registry missing|source run deleted/.test(String(e))) return missing();
    if (String(e).includes('registry name occupied')) return failure(400,'RESOURCE_ALREADY_EXISTS','Model already exists');
    if (String(e).includes('source purge pending')) return failure(409, 'INVALID_STATE', 'Source purge is pending');
    if (String(e).includes('invalid model directory')) return invalid();
    return failure(503, 'TEMPORARILY_UNAVAILABLE', 'Registry unavailable');
  }
}

// Version pages use an actor-bound cursor with a distinct domain. Every page
// rechecks both the model and the source experiment in its data query.
async function searchVersions(url,db,digest,cursorKey) {
  const params=url.searchParams;
  if ([...params.keys()].some(k=>!['filter','max_results','order_by','page_token'].includes(k) ||
      params.getAll(k).length!==1)) return invalid();
  const filter=params.get('filter') ?? '';
  const match=/^\s*(name|run_id)\s*=\s*(['"])([a-zA-Z0-9_.-]{1,128})\2\s*$/.exec(filter);
  const order=(params.get('order_by') ?? '').toLowerCase().trim();
  const raw=params.get('max_results') ?? '10000';
  if ((filter && !match) || (order && !/^version_number (asc|desc)$/.test(order)) ||
      !/^[1-9][0-9]*$/.test(raw) || Number(raw)>200000) return invalid();
  const limit=Math.min(100,Number(raw));
  if (typeof cursorKey!=='string' || !/^[a-f0-9]{64}$/.test(cursorKey))
    return failure(503,'TEMPORARILY_UNAVAILABLE','Search unavailable');
  try {
    const bytes=hex=>Uint8Array.from(hex.match(/../g),v=>parseInt(v,16));
    const key=await crypto.subtle.importKey('raw',bytes(cursorKey),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
    const signed=data=>new TextEncoder().encode(JSON.stringify(['registry-versions',digest,filter,order,raw,data]));
    let cursor=null;
    if (params.has('page_token')) {
      const token=/^([A-Za-z0-9+/=]{1,512})\.([a-f0-9]{64})$/.exec(params.get('page_token'));
      if (!token || !await crypto.subtle.verify('HMAC',key,bytes(token[2]),signed(token[1]))) return invalid();
      cursor=JSON.parse(atob(token[1]));
    }
    const active=await db.prepare('SELECT 1 FROM credentials WHERE digest=? AND revoked=0 AND expires_at>unixepoch()').bind(digest).first();
    if (!active) return denied();
    const args=[digest,digest];
    let where='';
    if (match) {where+=match[1]==='name'?' AND v.name=?':' AND v.run_id=?';args.push(match[3]);}
    const byVersion=order!=='';
    const asc=order.endsWith(' asc');
    const updated='coalesce(v.updated_at,v.created_at)';
    if (cursor) {
      if (byVersion) {
        where+=` AND (v.version ${asc?'>':'<'} ? OR (v.version=? AND v.name>?))`;
        args.push(cursor.version,cursor.version,cursor.name);
      } else {
        where+=` AND (${updated}<? OR (${updated}=? AND (v.name>? OR (v.name=? AND v.version<?))))`;
        args.push(cursor.time,cursor.time,cursor.name,cursor.name,cursor.version);
      }
    }
    const sort=byVersion ? `v.version ${asc?'ASC':'DESC'},v.name` : `${updated} DESC,v.name,v.version DESC`;
    const rows=(await db.prepare(`SELECT ${versionColumns} FROM model_versions v JOIN runs r ON r.run_id=v.run_id
      JOIN model_permissions m ON m.name=v.name AND m.action='read'
      JOIN credentials c ON c.id=m.credential_id
      WHERE c.digest=? AND c.revoked=0 AND c.expires_at>unixepoch() AND ${sourceScope}${where}
      ORDER BY ${sort} LIMIT ?`).bind(...args,limit+1).all()).results;
    const result={model_versions:rows.slice(0,limit).map(versionEntity)};
    if (rows.length>limit) {
      const row=rows[limit-1];
      const encoded=btoa(JSON.stringify({name:row.name,version:row.version,time:row.updated_at ?? row.created_at}));
      const mac=await crypto.subtle.sign('HMAC',key,signed(encoded));
      result.next_page_token=encoded+'.'+Array.from(new Uint8Array(mac),v=>v.toString(16).padStart(2,'0')).join('');
    }
    return Response.json(result,{headers:{'cache-control':'private, no-store'}});
  } catch {return failure(503,'TEMPORARILY_UNAVAILABLE','Version search unavailable');}
}

// A cursor is bound to the credential and selected query. Current grants are
// rechecked in the query on every page, including after a grant withdrawal.
async function searchModels(url, db, digest, cursorKey) {
  const params = url.searchParams;
  if (['max_results','page_token','filter'].some(k => params.getAll(k).length > 1)) return invalid();
  // Prompt metadata is excluded from this Registry, so the stock SDK's
  // default non-prompt predicate matches every admitted model.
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
    const rows = (await db.prepare(`SELECT m.* FROM registered_models m
      JOIN model_permissions p ON p.name=m.name AND p.action='read'
      JOIN credentials c ON c.id=p.credential_id
      WHERE c.digest=? AND c.revoked=0 AND c.expires_at>unixepoch() AND m.name>?
      ORDER BY m.name LIMIT ?`).bind(digest,after,limit+1).all()).results;
    const page = rows.slice(0,limit).map(row => ({name:row.name,...metadata(row)}));
    const result = {registered_models:page};
    if (rows.length > limit) {
      const encoded = btoa(JSON.stringify({after:page.at(-1).name,limit,filter}));
      const mac = await crypto.subtle.sign('HMAC',key,signed(encoded));
      result.next_page_token = encoded+'.'+Array.from(new Uint8Array(mac),b=>b.toString(16).padStart(2,'0')).join('');
    }
    return Response.json(result, {headers:{'cache-control':'private, no-store'}});
  } catch { return failure(503,'TEMPORARILY_UNAVAILABLE','Registry unavailable'); }
}
