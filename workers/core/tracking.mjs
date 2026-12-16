const prefix = '/api/2.0/mlflow/';
export const trackingRoutes = new Set([
  'POST experiments/create', 'POST runs/create', 'POST runs/log-parameter',
  'POST runs/log-inputs', 'POST runs/outputs', 'POST logged-models',
  'POST runs/log-metric', 'POST runs/set-tag', 'POST runs/search', 'GET runs/get', 'GET experiments/get-by-name',
].map(route => route.replace(' ', ` ${prefix}`)));
const error = (status, error_code, message) => Response.json({ error_code, message }, { status });
const denied = () => error(403, 'PERMISSION_DENIED', 'Permission denied');
const invalid = () => error(400, 'INVALID_PARAMETER_VALUE', 'Invalid request');
const scope = `EXISTS (SELECT 1 FROM credentials c JOIN permissions p ON p.credential_id=c.id
  WHERE c.digest=? AND c.revoked=0 AND c.expires_at>? AND p.experiment_id=? AND p.action=?)`;
const runScope = `EXISTS (SELECT 1 FROM runs r JOIN permissions p ON p.experiment_id=r.experiment_id
  JOIN credentials c ON c.id=p.credential_id WHERE r.run_id=? AND c.digest=? AND c.revoked=0
  AND c.expires_at>? AND p.action=?)`;
const goodId = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
const goodText = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;

// Private Browser interface. Every result, aggregate and suggestion derives
// from the same currently authorized set, in one D1 statement.
export async function browserRunSearch(url, db, digest, cursorKey) {
  const p = url.searchParams;
  const allowed = ['q','tag_key','tag_value','limit','cursor'];
  if ([...p.keys()].some(k => !allowed.includes(k) || p.getAll(k).length !== 1)) return invalid();
  const q = p.get('q') || '', tagKey = p.get('tag_key') || '', tagValue = p.get('tag_value') || '';
  const rawLimit = p.get('limit') || '20';
  if (q.length > 128 || tagKey.length > 250 || tagValue.length > 6000 || (!tagKey && p.has('tag_value')) || !/^[1-9][0-9]*$/.test(rawLimit) || +rawLimit > 100) return invalid();
  if (typeof cursorKey !== 'string' || !/^[0-9a-f]{64}$/.test(cursorKey)) return error(503,'TEMPORARILY_UNAVAILABLE','Search unavailable');
  const key = await crypto.subtle.importKey('raw',Uint8Array.from(cursorKey.match(/../g),b=>parseInt(b,16)),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
  const query = JSON.stringify([q,tagKey,tagValue,+rawLimit]);
  const queryHash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(query))),b=>b.toString(16).padStart(2,'0')).join('');
  const signed = encoded => new TextEncoder().encode(encoded+'.'+digest);
  let after = '';
  if (p.has('cursor')) {
    try {
      const [encoded,mac,extra] = p.get('cursor').split('.');
      if (!encoded || encoded.length > 2048 || !/^[a-f0-9]{64}$/.test(mac || '') || extra) return invalid();
      if (!await crypto.subtle.verify('HMAC',key,Uint8Array.from(mac.match(/../g),b=>parseInt(b,16)),signed(encoded))) return invalid();
      const state=JSON.parse(atob(encoded));
      if (state.query !== queryHash || !goodId(state.after)) return invalid();
      after=state.after;
    } catch { return invalid(); }
  }
  // FTS receives a literal phrase, so search operators cannot broaden scope.
  const literal = '"' + q.replaceAll('"','""') + '"';
  try {
    const active=await db.prepare('SELECT 1 FROM credentials WHERE digest=? AND revoked=0 AND expires_at>unixepoch()').bind(digest).first();
    if (!active) return denied();
    const result=await db.prepare(`WITH visible AS (
      SELECT r.run_id,r.run_name,r.experiment_id FROM runs r
      WHERE EXISTS (SELECT 1 FROM permissions p JOIN credentials c ON c.id=p.credential_id
        WHERE p.experiment_id=r.experiment_id AND p.action='read' AND c.digest=? AND c.revoked=0 AND c.expires_at>unixepoch())
      AND (?='' OR EXISTS (SELECT 1 FROM tracking_search f WHERE tracking_search MATCH ? AND f.entity_id=r.run_id AND f.entity IN ('run','tag')))
      AND (?='' OR EXISTS (SELECT 1 FROM run_tags t WHERE t.run_id=r.run_id AND t.key=? AND t.value=?))
    ), page AS (SELECT * FROM visible WHERE run_id>? ORDER BY run_id LIMIT ?)
    SELECT (SELECT count(*) FROM visible) AS total,
      (SELECT json_group_array(json_object('run_id',run_id,'run_name',run_name,'experiment_id',experiment_id)) FROM page) AS items,
      (SELECT json_group_array(run_name) FROM (SELECT DISTINCT run_name FROM visible ORDER BY run_name LIMIT 10)) AS suggestions`)
      .bind(digest,q,literal,tagKey,tagKey,tagValue,after,+rawLimit+1).first();
    const rows=JSON.parse(result.items), suggestions=JSON.parse(result.suggestions);
    const page=rows.slice(0,+rawLimit), body={runs:page,total:result.total,suggestions};
    if (rows.length>+rawLimit) {
      const encoded=btoa(JSON.stringify({after:page.at(-1).run_id,query:queryHash}));
      const mac=await crypto.subtle.sign('HMAC',key,signed(encoded));
      body.next_cursor=encoded+'.'+Array.from(new Uint8Array(mac),b=>b.toString(16).padStart(2,'0')).join('');
    }
    return Response.json(body,{headers:{'cache-control':'private, no-store'}});
  } catch { return error(503,'TEMPORARILY_UNAVAILABLE','Search unavailable'); }
}

async function runResponse(db, run, digest, now) {
  const params = (await db.prepare(`SELECT key,value FROM run_params WHERE run_id=? AND ${runScope}`).bind(run.run_id,run.run_id,digest,now,'read').all()).results;
  const tags = (await db.prepare(`SELECT key,value FROM run_tags WHERE run_id=? AND ${runScope}`).bind(run.run_id,run.run_id,digest,now,'read').all()).results;
  const metrics = (await db.prepare(`SELECT key,value,timestamp,step FROM run_metrics m WHERE run_id=?
    AND rowid=(SELECT rowid FROM run_metrics n WHERE n.run_id=m.run_id AND n.key=m.key
    ORDER BY step DESC,timestamp DESC,value DESC,rowid DESC LIMIT 1) AND ${runScope}`).bind(run.run_id,run.run_id,digest,now,'read').all()).results;
  let inputs, outputs;
  try {
    inputs = (await db.prepare(`SELECT d.dataset,i.tags FROM run_dataset_inputs i JOIN lineage_datasets d ON d.experiment_id=i.experiment_id AND d.name=i.name AND d.digest=i.digest WHERE i.run_id=? AND ${runScope}`).bind(run.run_id,run.run_id,digest,now,'read').all()).results.map(r=>({dataset:JSON.parse(r.dataset),tags:JSON.parse(r.tags)}));
    outputs = (await db.prepare(`SELECT model_id,step FROM run_model_outputs WHERE run_id=? AND ${runScope}`).bind(run.run_id,run.run_id,digest,now,'read').all()).results;
  } catch (e) { if (!String(e).includes('no such table')) throw e; }
  return {...(inputs ? {inputs:{dataset_inputs:inputs},outputs:{model_outputs:outputs}} : {}),info: {run_id:run.run_id, run_uuid:run.run_id, experiment_id:run.experiment_id,
    user_id:run.user_id, status:'RUNNING', start_time:run.start_time, lifecycle_stage:'active', run_name:run.run_name,
    artifact_uri:`mlflow-artifacts:/experiments/${run.experiment_id}/runs/${run.run_id}/artifacts`}, data:{params,tags,metrics}};
}

// Bounded SDK subset. Reject unimplemented grammar rather than widening a
// caller's search. Cursors are authenticated and re-check current grants.
async function sdkRunSearch(payload, db, digest, cursorKey, now) {
  if (Object.keys(payload).some(k=>!['experiment_ids','filter','run_view_type','max_results','order_by','page_token'].includes(k))) return invalid();
  const ids=payload.experiment_ids, limit=Number(payload.max_results ?? 1000);
  const filter=payload.filter ?? '', order=payload.order_by ?? [], token=payload.page_token ?? '';
  if (!Array.isArray(ids) || !ids.length || ids.length>100 || ids.some(id=>!goodId(id)) || new Set(ids).size!==ids.length ||
      !Number.isSafeInteger(limit) || limit<1 || limit>1000 || typeof filter!=='string' || typeof token!=='string' ||
      !Array.isArray(order) || (order.length && (order.length!==1 || !/^attributes\.start_time\s+DESC$/i.test(order[0]))) ||
      ![undefined,'ACTIVE_ONLY',1].includes(payload.run_view_type)) return invalid();
  // Each run is hydrated with multiple individually authorized reads. Bound
  // the actual page size while preserving the requested limit in the cursor.
  // A continuation token lets SDK clients retrieve the remainder.
  const pageLimit=Math.min(limit,7);
  const tag=filter ? /^tags\.([A-Za-z0-9_.-]{1,250})\s*=\s*'([^'\\]{0,1000})'$/.exec(filter) : null;
  if (filter && !tag) return invalid();
  if (typeof cursorKey!=='string' || !/^[0-9a-f]{64}$/.test(cursorKey)) return error(503,'TEMPORARILY_UNAVAILABLE','Search unavailable');
  const key=await crypto.subtle.importKey('raw',Uint8Array.from(cursorKey.match(/../g),b=>parseInt(b,16)),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
  const query=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([ids,limit,filter,order])))),b=>b.toString(16).padStart(2,'0')).join('');
  const signed=s=>new TextEncoder().encode(s+'.'+digest);
  let afterTime=null, afterId='';
  if (token) {
    try {
      const [encoded,mac,extra]=token.split('.');
      if (!encoded || encoded.length>4096 || !/^[a-f0-9]{64}$/.test(mac||'') || extra || !await crypto.subtle.verify('HMAC',key,Uint8Array.from(mac.match(/../g),b=>parseInt(b,16)),signed(encoded))) return invalid();
      const cursor=JSON.parse(atob(encoded));
      if (cursor.query!==query || !Number.isSafeInteger(cursor.time) || !goodId(cursor.id)) return invalid();
      afterTime=cursor.time; afterId=cursor.id;
    } catch {return invalid();}
  }
  if (!await db.prepare('SELECT 1 FROM credentials WHERE digest=? AND revoked=0 AND expires_at>unixepoch()').bind(digest).first()) return denied();
  const rows=(await db.prepare(`SELECT r.* FROM runs r WHERE r.experiment_id IN (SELECT value FROM json_each(?))
    AND EXISTS (SELECT 1 FROM credentials c JOIN permissions p ON p.credential_id=c.id WHERE c.digest=? AND c.revoked=0 AND c.expires_at>unixepoch() AND p.experiment_id=r.experiment_id AND p.action='read')
    AND (? IS NULL OR EXISTS (SELECT 1 FROM run_tags t WHERE t.run_id=r.run_id AND t.key=? AND t.value=?))
    AND (? IS NULL OR r.start_time<? OR (r.start_time=? AND r.run_id>?)) ORDER BY r.start_time DESC,r.run_id ASC LIMIT ?`)
    .bind(JSON.stringify(ids),digest,tag?.[1] ?? null,tag?.[1] ?? null,tag?.[2] ?? null,afterTime,afterTime,afterTime,afterId,pageLimit+1).all()).results;
  const page=rows.slice(0,pageLimit), runs=[];
  for (const row of page) {
    const run=await runResponse(db,row,digest,Math.floor(Date.now()/1000));
    if (!await db.prepare(`SELECT 1 WHERE ${runScope}`).bind(row.run_id,digest,Math.floor(Date.now()/1000),'read').first()) return denied();
    runs.push(run);
  }
  const result={runs};
  if(rows.length>pageLimit){const last=page.at(-1),encoded=btoa(JSON.stringify({query,time:last.start_time,id:last.run_id}));
    const mac=await crypto.subtle.sign('HMAC',key,signed(encoded));
    result.next_page_token=encoded+'.'+Array.from(new Uint8Array(mac),b=>b.toString(16).padStart(2,'0')).join('');}
  return Response.json(result,{headers:{'cache-control':'private, no-store'}});
}

export async function handleTracking(request, db, digest, now, cursorKey) {
  const url = new URL(request.url);
  const path = url.pathname.slice(prefix.length);
  let payload = {};
  if (request.method === 'POST') {
    try {
      const reader = request.body?.getReader();
      if (!reader) return invalid();
      let total = 0, text = '';
      const decoder = new TextDecoder();
      while (true) {
        const {value, done} = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > 65536) { await reader.cancel(); return invalid(); }
        text += decoder.decode(value, {stream:true});
      }
      payload = JSON.parse(text + decoder.decode());
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return invalid();
    } catch { return invalid(); }
  }
  try {
    if (path === 'runs/search') return await sdkRunSearch(payload,db,digest,cursorKey,now);
    if (path === 'logged-models' || path.startsWith('logged-models/')) {
      if (request.method === 'POST') {
        if (!goodId(payload.experiment_id) || !goodId(payload.source_run_id) || !goodText(payload.name,250) || payload.tags?.length || payload.params?.length || payload.model_type) return invalid();
        const modelId = 'm-' + crypto.randomUUID().replaceAll('-', '');
        const directory = `models/${modelId}/artifacts`;
        const created = Date.now();
        const result = await db.prepare(`INSERT INTO logged_models SELECT ?,r.experiment_id,r.run_id,?,?,? FROM runs r WHERE r.run_id=? AND r.experiment_id=? AND ${runScope}`)
          .bind(modelId,payload.name,directory,created,payload.source_run_id,payload.experiment_id,payload.source_run_id,digest,now,'write').run();
        if (!result.meta.changes) return denied();
        return Response.json({model:{info:{experiment_id:payload.experiment_id,model_id:modelId,name:payload.name,artifact_uri:`mlflow-artifacts:/experiments/${payload.experiment_id}/runs/${payload.source_run_id}/artifacts/${directory}`,creation_timestamp_ms:created,last_updated_timestamp_ms:created,source_run_id:payload.source_run_id,status:'LOGGED_MODEL_PENDING',tags:[]},data:{params:[],metrics:[]}}});
      }
      const modelId = path.slice('logged-models/'.length);
      const row = await db.prepare(`SELECT m.* FROM logged_models m WHERE m.model_id=? AND EXISTS (SELECT 1 FROM credentials c JOIN permissions p ON p.credential_id=c.id WHERE c.digest=? AND c.revoked=0 AND c.expires_at>? AND p.experiment_id=m.experiment_id AND p.action='read')`).bind(modelId,digest,now).first();
      if (!row) return error(404,'RESOURCE_DOES_NOT_EXIST','Model not found');
      const versions = (await db.prepare(`SELECT v.name,v.version FROM model_versions v WHERE v.model_id=? AND EXISTS (SELECT 1 FROM credentials c JOIN model_permissions p ON p.credential_id=c.id WHERE c.digest=? AND c.revoked=0 AND c.expires_at>? AND p.name=v.name AND p.action='read') AND EXISTS (SELECT 1 FROM credentials c JOIN permissions p ON p.credential_id=c.id WHERE c.digest=? AND c.revoked=0 AND c.expires_at>? AND p.experiment_id=? AND p.action='read') ORDER BY v.name,v.version`).bind(modelId,digest,now,digest,now,row.experiment_id).all()).results;
      if (!await db.prepare(`SELECT 1 WHERE ${runScope}`).bind(row.source_run_id,digest,now,'read').first()) return denied();
      const tags = versions.length ? [{key:'mlflow.modelVersions',value:JSON.stringify(versions.map(v=>({name:v.name,version:String(v.version)})))}] : [];
      return Response.json({model:{info:{experiment_id:row.experiment_id,model_id:row.model_id,name:row.name,artifact_uri:`mlflow-artifacts:/experiments/${row.experiment_id}/runs/${row.source_run_id}/artifacts/${row.directory}`,creation_timestamp_ms:row.created_at,last_updated_timestamp_ms:row.created_at,source_run_id:row.source_run_id,status:'LOGGED_MODEL_PENDING',tags},data:{params:[],metrics:[]}}});
    }
    if (path === 'experiments/get-by-name') {
      const name = url.searchParams.get('experiment_name');
      if (!goodText(name,256)) return invalid();
      const experiment = await db.prepare(`SELECT e.experiment_id,e.name FROM experiments e
        JOIN permissions p ON p.experiment_id=e.experiment_id JOIN credentials c ON c.id=p.credential_id
        WHERE e.name=? AND c.digest=? AND c.revoked=0 AND c.expires_at>? AND p.action='read'`)
        .bind(name,digest,now).first();
      if (!experiment) return error(404,'RESOURCE_DOES_NOT_EXIST','Experiment not found');
      return Response.json({experiment:{...experiment,lifecycle_stage:'active',artifact_location:`mlflow-artifacts:/experiments/${experiment.experiment_id}`}});
    }
    if (path === 'experiments/create') {
      if (!goodText(payload.name, 256) || payload.artifact_location || payload.tags?.length) return invalid();
      const id = crypto.randomUUID().replaceAll('-', '');
      const result = await db.prepare(`INSERT INTO experiment_creation SELECT ?,?,c.id FROM credentials c
        JOIN experiment_creators p ON p.credential_id=c.id WHERE c.digest=? AND c.revoked=0 AND c.expires_at>?`)
        .bind(id,payload.name,digest,now).run();
      return result.meta.changes ? Response.json({experiment_id:id}) : denied();
    }
    if (path === 'runs/create') {
      if (!goodId(payload.experiment_id) || (payload.run_name && !goodText(payload.run_name, 250))) return invalid();
      const tags = payload.tags ?? [];
      if (!Array.isArray(tags) || tags.length > 100 || tags.some(tag => !tag || typeof tag !== 'object' || !goodText(tag.key,250) || typeof tag.value !== 'string' || tag.value.length > 6000) || new Set(tags.map(tag => tag.key)).size !== tags.length) return invalid();
      const id = crypto.randomUUID().replaceAll('-', '');
      const name = payload.run_name || id;
      const user = typeof payload.user_id === 'string' ? payload.user_id : '';
      const start = Number(payload.start_time ?? Date.now());
      if (!Number.isSafeInteger(start)) return invalid();
      const statement = db.prepare(`INSERT INTO runs SELECT ?,?,?,?,? WHERE ${scope}
        AND EXISTS (SELECT 1 FROM experiments WHERE experiment_id=?)`)
        .bind(id,payload.experiment_id,user,start,name,digest,now,payload.experiment_id,'write',payload.experiment_id);
      const statements = [statement, ...tags.map(tag => db.prepare(`INSERT INTO run_tags SELECT ?,?,? WHERE ${runScope}`).bind(id,tag.key,tag.value,id,digest,now,'write'))];
      const [result] = await db.batch(statements);
      if (!result.meta.changes) return denied();
      return Response.json({run:await runResponse(db,{run_id:id,experiment_id:payload.experiment_id,user_id:user,start_time:start,run_name:name},digest,now)});
    }
    const id = request.method === 'GET' ? url.searchParams.get('run_id') : payload.run_id;
    if (!goodId(id)) return invalid();
    const action = request.method === 'GET' ? 'read' : 'write';
    const run = await db.prepare(`SELECT * FROM runs WHERE run_id=? AND ${runScope}`).bind(id,id,digest,now,action).first();
    if (!run) {
      const exists = await db.prepare('SELECT 1 AS found FROM runs WHERE run_id=?').bind(id).first();
      return exists ? denied() : error(404,'RESOURCE_DOES_NOT_EXIST','Run not found');
    }
    if (request.method === 'GET') return Response.json({run:await runResponse(db,run,digest,now)});
    if (path === 'runs/log-inputs') {
      const stringField=(value,max)=>typeof value==='string' && value.length<=max;
      const fields=(value,allowed)=>Object.keys(value).every(key=>allowed.includes(key));
      const validDataset=d=>d && typeof d==='object' && !Array.isArray(d) && fields(d,['dataset','tags']) && d.dataset && typeof d.dataset==='object' && !Array.isArray(d.dataset) && fields(d.dataset,['name','digest','source_type','source','schema','profile'])
        && stringField(d.dataset.name,500) && stringField(d.dataset.digest,36)
        && stringField(d.dataset.source_type,250) && stringField(d.dataset.source,65535)
        && (d.dataset.schema == null || stringField(d.dataset.schema,1048575))
        && (d.dataset.profile == null || stringField(d.dataset.profile,16777215))
        && (d.tags == null || (Array.isArray(d.tags) && d.tags.every(t=>t && typeof t==='object' && !Array.isArray(t) && fields(t,['key','value']) && stringField(t.key,255) && stringField(t.value,500))));
      if (!Array.isArray(payload.datasets) || payload.models?.length || payload.datasets.length > 100 || payload.datasets.some(d=>!validDataset(d))) return invalid();
      const unique = new Map();
      for (const d of payload.datasets) { const key=JSON.stringify([d.dataset.name,d.dataset.digest]); if (!unique.has(key)) unique.set(key,d); }
      const statements=[];
      for (const d of unique.values()) {
        statements.push(db.prepare(`INSERT INTO lineage_datasets SELECT r.experiment_id,?,?,? FROM runs r WHERE r.run_id=? AND ${runScope} ON CONFLICT DO NOTHING`).bind(d.dataset.name,d.dataset.digest,JSON.stringify(d.dataset),id,id,digest,now,'write'));
        statements.push(db.prepare(`INSERT INTO run_dataset_inputs SELECT r.run_id,r.experiment_id,?,?,? FROM runs r WHERE r.run_id=? AND ${runScope} ON CONFLICT DO NOTHING`).bind(d.dataset.name,d.dataset.digest,JSON.stringify(d.tags || []),id,id,digest,now,'write'));
      }
      if (statements.length) {
        await db.batch(statements);
        if (!await db.prepare(`SELECT 1 WHERE ${runScope}`).bind(id,digest,now,'write').first()) return denied();
      }
      return Response.json({});
    }
    if (path === 'runs/outputs') {
      if (!Array.isArray(payload.models) || payload.models.length > 100 || payload.models.some(m => !goodId(m.model_id) || !Number.isSafeInteger(Number(m.step)))) return invalid();
      if (payload.models.length) {
        const result=await db.prepare(`INSERT INTO run_model_outputs(run_id,model_id,step)
          SELECT ?,CASE WHEN EXISTS (SELECT 1 FROM logged_models WHERE model_id=json_extract(j.value,'$.model_id') AND source_run_id=?) THEN json_extract(j.value,'$.model_id') ELSE NULL END,
          CAST(json_extract(j.value,'$.step') AS INTEGER) FROM json_each(?) j WHERE ${runScope} ON CONFLICT DO NOTHING`)
          .bind(id,id,JSON.stringify(payload.models),id,digest,now,'write').run();
        if (!result.success) return invalid();
        if (!result.meta.changes && !await db.prepare(`SELECT 1 WHERE ${runScope}`).bind(id,digest,now,'write').first()) return denied();
      }
      return Response.json({});
    }
    if (!goodText(payload.key,250)) return invalid();
    if (path === 'runs/log-metric') {
      const value = Number(payload.value), timestamp = Number(payload.timestamp), step = Number(payload.step ?? 0);
      if (!Number.isFinite(value) || !Number.isSafeInteger(timestamp) || !Number.isSafeInteger(step)) return invalid();
      // A duplicate finite sample is a successful retry, not another history row.
      const result = await db.prepare(`INSERT INTO run_metrics SELECT ?,?,?,?,? WHERE ${runScope}
        AND NOT EXISTS (SELECT 1 FROM run_metrics WHERE run_id=? AND key=? AND value=? AND timestamp=? AND step=?)`)
        .bind(id,payload.key,value,timestamp,step,id,digest,now,action,id,payload.key,value,timestamp,step).run();
      if (result.meta.changes) return Response.json({});
      const duplicate = await db.prepare(`SELECT 1 AS found FROM run_metrics WHERE run_id=? AND key=? AND value=? AND timestamp=? AND step=? AND ${runScope}`)
        .bind(id,payload.key,value,timestamp,step,id,digest,now,action).first();
      return duplicate ? Response.json({}) : denied();
    }
    if (typeof payload.value !== 'string' || payload.value.length > 6000) return invalid();
    const table = path === 'runs/log-parameter' ? 'run_params' : 'run_tags';
    const conflict = path === 'runs/log-parameter' ? 'DO NOTHING' : 'DO UPDATE SET value=excluded.value';
    const result = await db.prepare(`INSERT INTO ${table} SELECT ?,?,? WHERE ${runScope}
      ON CONFLICT(run_id,key) ${conflict}`).bind(id,payload.key,payload.value,id,digest,now,action).run();
    if (!result.meta.changes && table === 'run_params') {
      const current = await db.prepare(`SELECT value FROM run_params WHERE run_id=? AND key=? AND ${runScope}`)
        .bind(id,payload.key,id,digest,now,action).first();
      if (!current) return denied();
      if (current.value !== payload.value) return invalid();
      return Response.json({});
    }
    return result.meta.changes ? Response.json({}) : denied();
  } catch (e) {
    if (path === 'experiments/create' && (String(e).includes('UNIQUE constraint failed') || String(e).includes('experiment name exists'))) return error(400,'RESOURCE_ALREADY_EXISTS','Experiment already exists');
    if (path === 'runs/outputs' && String(e).includes('NOT NULL constraint failed')) return invalid();
    return error(503,'TEMPORARILY_UNAVAILABLE','Core unavailable');
  }
}
