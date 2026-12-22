const prefix = '/api/2.0/mlflow/';
export const trackingRoutes = new Set([
  'GET experiments/search', 'POST experiments/search', 'POST experiments/delete',
  'POST experiments/update', 'POST experiments/restore', 'POST experiments/delete-experiment-tag',
  'POST experiments/create', 'POST runs/create', 'POST runs/log-parameter',
  'POST runs/update', 'POST runs/delete', 'POST runs/restore', 'POST runs/delete-tag', 'POST runs/log-batch', 'POST logged-models/search',
  'POST runs/log-inputs', 'POST runs/outputs', 'POST logged-models',
  'POST runs/log-metric', 'POST runs/set-tag', 'POST runs/search', 'GET runs/get', 'GET metrics/get-history', 'GET experiments/get-by-name',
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

// The historical PoC and T02 witnesses deliberately stop before migration 0018.
async function lifecycleEnabled(db) {
  return !!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='view' AND name='runs_with_state'").bind().first();
}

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
    const lifecycle=await lifecycleEnabled(db);
    const result=await db.prepare(`WITH visible AS (
      SELECT r.run_id,r.run_name,r.experiment_id FROM ${lifecycle?'runs_with_state':'runs'} r
      WHERE ${lifecycle?"r.lifecycle_stage='active' AND ":''}EXISTS (SELECT 1 FROM permissions p JOIN credentials c ON c.id=p.credential_id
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

function runInfo(run) {
  return {run_id:run.run_id, run_uuid:run.run_id, experiment_id:run.experiment_id,
    user_id:run.user_id, status:run.status ?? 'RUNNING', start_time:run.start_time, lifecycle_stage:run.lifecycle_stage ?? 'active', run_name:run.run_name,
    ...(run.end_time!=null ? {end_time:run.end_time} : {}),
    artifact_uri:`mlflow-artifacts:/experiments/${run.experiment_id}/runs/${run.run_id}/artifacts`};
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
  return {...(inputs ? {inputs:{dataset_inputs:inputs},outputs:{model_outputs:outputs}} : {}),info:runInfo(run), data:{params,tags,metrics}};
}

// Bounded SDK subset. Reject unimplemented grammar rather than widening a
// caller's search. Cursors are authenticated and re-check current grants.
async function sdkRunSearch(payload, db, digest, cursorKey, now) {
  if (Object.keys(payload).some(k=>!['experiment_ids','filter','run_view_type','max_results','order_by','page_token'].includes(k))) return invalid();
  const ids=payload.experiment_ids, limit=Number(payload.max_results ?? 1000);
  const filter=payload.filter ?? '', order=payload.order_by ?? [], token=payload.page_token ?? '';
  if (!Array.isArray(ids) || !ids.length || ids.length>100 || ids.some(id=>!goodId(id)) || new Set(ids).size!==ids.length ||
      !Number.isSafeInteger(limit) || limit<1 || limit>1000 || typeof filter!=='string' || typeof token!=='string' ||
      !Array.isArray(order) || (order.length && (order.length!==1 || typeof order[0]!=='string' || !/^attributes\.start_time\s+(?:ASC|DESC)$/i.test(order[0]))) ||
      ![undefined,'ACTIVE_ONLY','DELETED_ONLY','ALL',1,2,3].includes(payload.run_view_type)) return invalid();
  // Capture schema capability and credential status with one query. Leave the
  // original per-page budget and the later per-row grant checks intact.
  const capability=await db.prepare(`SELECT EXISTS(SELECT 1 FROM sqlite_master
    WHERE type='view' AND name='runs_with_state') AS lifecycle FROM credentials
    WHERE digest=? AND revoked=0 AND expires_at>unixepoch()`).bind(digest).first();
  if (!capability) return denied();
  const lifecycle=capability.lifecycle;
  const view=['DELETED_ONLY',2].includes(payload.run_view_type) ? 'deleted'
    : ['ALL',3].includes(payload.run_view_type) ? 'all' : 'active';
  if (!lifecycle && view!=='active') return invalid();
  // Each run is hydrated with multiple individually authorized reads. Bound
  // the actual page size while preserving the requested limit in the cursor.
  // A continuation token lets SDK clients retrieve the remainder.
  const pageLimit=Math.min(limit,7);
  const tag=filter ? /^tags\.([A-Za-z0-9_.-]{1,250})\s*(=|LIKE)\s*'([^'\\\u0000]{0,1000})'$/i.exec(filter) : null;
  if (filter && !tag) return invalid();
  const ascending=Boolean(order.length && /\sASC$/i.test(order[0]));
  const timeDirection=ascending ? 'ASC' : 'DESC';
  const timeComparison=ascending ? '>' : '<';
  const tagComparison=tag?.[2].toUpperCase()==='LIKE' ? 'LIKE' : '=';
  if (typeof cursorKey!=='string' || !/^[0-9a-f]{64}$/.test(cursorKey)) return error(503,'TEMPORARILY_UNAVAILABLE','Search unavailable');
  const key=await crypto.subtle.importKey('raw',Uint8Array.from(cursorKey.match(/../g),b=>parseInt(b,16)),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
  const query=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([ids,limit,filter,order,view])))),b=>b.toString(16).padStart(2,'0')).join('');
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
  const rows=(await db.prepare(`SELECT r.* FROM ${lifecycle?'runs_with_state':'runs'} r
    WHERE ${lifecycle && view!=='all' ? "r.lifecycle_stage='"+view+"' AND " : ''}r.experiment_id IN (SELECT value FROM json_each(?))
    AND EXISTS (SELECT 1 FROM credentials c JOIN permissions p ON p.credential_id=c.id WHERE c.digest=? AND c.revoked=0 AND c.expires_at>unixepoch() AND p.experiment_id=r.experiment_id AND p.action='read')
    AND (? IS NULL OR EXISTS (SELECT 1 FROM run_tags t WHERE t.run_id=r.run_id AND t.key=? AND t.value ${tagComparison} ?))
    AND (? IS NULL OR r.start_time${timeComparison}? OR (r.start_time=? AND r.run_id>?))
    ORDER BY r.start_time ${timeDirection},r.run_id ASC LIMIT ?`)
    .bind(JSON.stringify(ids),digest,tag?.[1] ?? null,tag?.[1] ?? null,tag?.[3] ?? null,afterTime,afterTime,afterTime,afterId,pageLimit+1).all()).results;
  const page=rows.slice(0,pageLimit), runs=[];
  for (const row of page) {
    const run=await runResponse(db,row,digest,Math.floor(Date.now()/1000));
    runs.push(run);
  }
  // Recheck the whole page together after hydrating all selected rows.
  if (page.length) {
    const unauthorized=await db.prepare(`SELECT 1 FROM json_each(?) selected
      WHERE NOT EXISTS (SELECT 1 FROM runs r
        JOIN permissions p ON p.experiment_id=r.experiment_id
        JOIN credentials c ON c.id=p.credential_id
        WHERE r.run_id=selected.value AND c.digest=? AND c.revoked=0
          AND c.expires_at>? AND p.action='read') LIMIT 1`)
      .bind(JSON.stringify(page.map(row=>row.run_id)),digest,Math.floor(Date.now()/1000)).first();
    if (unauthorized) return denied();
  }
  const result={runs};
  if(rows.length>pageLimit){const last=page.at(-1),encoded=btoa(JSON.stringify({query,time:last.start_time,id:last.run_id}));
    const mac=await crypto.subtle.sign('HMAC',key,signed(encoded));
    result.next_page_token=encoded+'.'+Array.from(new Uint8Array(mac),b=>b.toString(16).padStart(2,'0')).join('');}
  return Response.json(result,{headers:{'cache-control':'private, no-store'}});
}

// IDs, names and tag values are always bound. Only the fixed projection,
// validated sort column and direction enter the statement text.
const experimentAccess = `JOIN permissions p ON p.experiment_id=e.experiment_id
  JOIN credentials c ON c.id=p.credential_id
  WHERE c.digest=? AND c.revoked=0 AND c.expires_at>unixepoch() AND p.action='read'`;
const experimentProjection = `e.experiment_id,e.name,
  (SELECT json_group_array(json_object('key',t.key,'value',t.value))
   FROM experiment_tags t WHERE t.experiment_id=e.experiment_id) AS tags`;
const experimentState = 'l.lifecycle_stage,l.creation_time,l.last_update_time';
const lifecycleJoin = 'JOIN experiment_lifecycle l ON l.experiment_id=e.experiment_id';
const projectExperiment = row => ({
  ...row, tags: JSON.parse(row.tags),
  artifact_location: `mlflow-artifacts:/experiments/${row.experiment_id}`,
});
const experimentMissing = () => error(404,'RESOURCE_DOES_NOT_EXIST','Experiment or tag not found');

export async function readExperiment(db, digest, selector) {
  // P05 fixtures have only the bootstrap schema. Never mask an actual
  // lifecycle query failure by silently returning an active experiment.
  const migrated = await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='experiment_lifecycle'").bind().first();
  const state = migrated ? experimentState : "'active' AS lifecycle_stage";
  const field = selector.id ? 'e.experiment_id' : 'e.name';
  const row = await db.prepare(`SELECT ${experimentProjection},${state}
    FROM experiments e ${migrated ? lifecycleJoin : ''} ${experimentAccess} AND ${field}=?`)
    .bind(digest,selector.id ?? selector.name).first();
  return row ? Response.json({experiment:projectExperiment(row)}) : experimentMissing();
}

async function mutateExperiment(path, body, db, digest) {
  const id = body.experiment_id;
  const rename = path === 'experiments/update';
  const untag = path === 'experiments/delete-experiment-tag';
  const extra = rename ? 'new_name' : untag ? 'key' : null;
  if (!goodId(id) || Object.keys(body).some(k => k !== 'experiment_id' && k !== extra) ||
      (extra && !goodText(body[extra], rename ? 256 : 250))) return invalid();
  const hasWrite = `EXISTS (SELECT 1 FROM credentials c JOIN permissions p ON p.credential_id=c.id
    WHERE c.digest=? AND c.revoked=0 AND c.expires_at>unixepoch() AND p.experiment_id=? AND p.action='write')`;
  const active = "EXISTS (SELECT 1 FROM experiment_lifecycle WHERE experiment_id=? AND lifecycle_stage='active')";
  let statement;
  if (rename) {
    statement = db.prepare(`UPDATE experiments SET name=? WHERE experiment_id=? AND ${active} AND ${hasWrite}`)
      .bind(body.new_name,id,id,digest,id);
  } else if (untag) {
    statement = db.prepare(`DELETE FROM experiment_tags WHERE experiment_id=? AND key=? AND ${active} AND ${hasWrite}`)
      .bind(id,body.key,id,digest,id);
  } else {
    const restore = path === 'experiments/restore';
    statement = db.prepare(`UPDATE experiment_lifecycle SET lifecycle_stage=?,last_update_time=CAST(unixepoch('subsec')*1000 AS INTEGER)
      WHERE experiment_id=? AND lifecycle_stage=? AND ${hasWrite}`)
      .bind(restore ? 'active' : 'deleted',id,restore ? 'deleted' : 'active',digest,id);
  }
  if ((await statement.run()).meta.changes) return Response.json({});
  const state = await db.prepare(`SELECT lifecycle_stage FROM experiment_lifecycle WHERE experiment_id=? AND ${hasWrite}`)
    .bind(id,digest,id).first();
  if (!state) return denied();
  if (state.lifecycle_stage === 'deleted' && rename) return error(500,'INVALID_STATE','Experiment is deleted');
  if (state.lifecycle_stage === 'deleted' && untag) return invalid();
  return experimentMissing();
}

async function searchExperiments(input, db, digest, cursorKey) {
  if (input instanceof URLSearchParams) {
    if ([...input.keys()].some(k => k !== 'order_by' && input.getAll(k).length !== 1)) return invalid();
    input = {...Object.fromEntries(input), order_by:input.getAll('order_by')};
  }
  if (Object.keys(input).some(k => !['view_type','filter','order_by','max_results','page_token'].includes(k))) return invalid();
  const {view_type:view='ACTIVE_ONLY',filter='',order_by:order=[],max_results:size=1000,page_token:token} = input;
  if (!['ACTIVE_ONLY','DELETED_ONLY','ALL'].includes(view) || typeof filter !== 'string' || filter.length>1024 ||
      !Array.isArray(order) || order.length>1 || (order.length && typeof order[0] !== 'string') ||
      !['number','string'].includes(typeof size) || !/^[1-9]\d{0,4}$/.test(size) || Number(size)>50000) return invalid();
  const limit = Math.min(50,Number(size));
  const sort = /^(?:attributes\.)?(name|creation_time|last_update_time)(?: (ASC|DESC))?$/.exec(order[0] ?? 'creation_time DESC');
  if (!sort) return invalid();
  const col = sort[1] === 'name' ? 'e.name' : 'l.'+sort[1];
  const direction = sort[2] ?? 'ASC';
  const clauses = [], args = [digest];
  if (view !== 'ALL') {
    clauses.push('l.lifecycle_stage=?');
    args.push(view === 'DELETED_ONLY' ? 'deleted' : 'active');
  }
  if (filter) {
    const match = /^(?:(?:attributes\.)?name|tags\.([A-Za-z0-9_.-]{1,250}))\s*=\s*'([^']*)'$/.exec(filter);
    if (!match) return invalid();
    if (match[1]) {
      clauses.push('EXISTS (SELECT 1 FROM experiment_tags ft WHERE ft.experiment_id=e.experiment_id AND ft.key=? AND ft.value=?)');
      args.push(match[1],match[2]);
    } else {
      clauses.push('e.name=?');
      args.push(match[2]);
    }
  }
  if (typeof cursorKey !== 'string' || cursorKey.length < 32) return error(503,'TEMPORARILY_UNAVAILABLE','Search unavailable');
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw',encoder.encode(cursorKey),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
  const signed = value => encoder.encode(JSON.stringify(['experiments-v1',digest,view,filter,order,Number(size),value]));
  if (token !== undefined) {
    if (!goodText(token,4096) || !/^[A-Za-z0-9+/]+=*[.][0-9a-f]{64}$/.test(token)) return invalid();
    const [encoded,signature] = token.split('.');
    const bytes = Uint8Array.from(signature.match(/../g),hex => parseInt(hex,16));
    if (!await crypto.subtle.verify('HMAC',key,bytes,signed(encoded))) return invalid();
    const [value,id] = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(encoded),c => c.charCodeAt(0))));
    clauses.push(`(${col} ${direction === 'DESC' ? '<' : '>'} ? OR (${col}=? AND e.experiment_id>?))`);
    args.push(value,value,id);
  }
  if (!await db.prepare('SELECT 1 FROM credentials WHERE digest=? AND revoked=0 AND expires_at>unixepoch()').bind(digest).first()) return denied();
  const rows = (await db.prepare(`SELECT ${experimentProjection},${experimentState}
    FROM experiments e ${lifecycleJoin} ${experimentAccess} ${clauses.map(c => 'AND '+c).join(' ')}
    ORDER BY ${col} ${direction},e.experiment_id ASC LIMIT ?`).bind(...args,limit+1).all()).results;
  const result = {experiments:rows.slice(0,limit).map(projectExperiment)};
  if (rows.length > limit) {
    const last = rows[limit-1];
    const encoded = btoa(String.fromCharCode(...encoder.encode(JSON.stringify([last[sort[1]],last.experiment_id]))));
    const signature = await crypto.subtle.sign('HMAC',key,signed(encoded));
    result.next_page_token = encoded+'.'+Array.from(new Uint8Array(signature),b => b.toString(16).padStart(2,'0')).join('');
  }
  return Response.json(result,{headers:{'cache-control':'private, no-store'}});
}

export async function handleTracking(request, db, digest, now, cursorKey) {
  const url = new URL(request.url);
  const path = url.pathname.slice(prefix.length);
  let payload = {};
  if (request.method === 'POST' || request.method === 'PATCH' || (request.method==='DELETE' && request.body)) {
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
      payload = total===0 && request.method==='DELETE' ? {} : JSON.parse(text + decoder.decode());
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return invalid();
    } catch { return invalid(); }
  }
  try {
    if (['runs/update','runs/delete','runs/restore','runs/delete-tag','runs/log-batch'].includes(path)) {
      return await runMutation(db,digest,path,payload);
    }
    if (path === 'runs/search') return await sdkRunSearch(payload,db,digest,cursorKey,now);
    if (path === 'logged-models' || path.startsWith('logged-models/')) {
      if (await lifecycleEnabled(db)) return await loggedModels(request,db,digest,path,payload,cursorKey);
      if (request.method!=='GET' && !(request.method==='POST' && path==='logged-models')) return invalid();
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
    if (path === 'experiments/search') return await searchExperiments(request.method === 'GET' ? url.searchParams : payload,db,digest,cursorKey);
    if (['experiments/delete','experiments/restore','experiments/update','experiments/delete-experiment-tag'].includes(path)) {
      return await mutateExperiment(path,payload,db,digest);
    }
    if (path === 'experiments/get-by-name') {
      const name = url.searchParams.get('experiment_name');
      if (!goodText(name,256)) return invalid();
      return await readExperiment(db,digest,{name});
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
      const nameTag = tags.find(tag=>tag.key==='mlflow.runName');
      if (nameTag && (!goodText(nameTag.value,250) || (payload.run_name && payload.run_name!==nameTag.value))) return invalid();
      const name = payload.run_name || nameTag?.value || id;
      if (!nameTag && await lifecycleEnabled(db)) tags.push({key:'mlflow.runName',value:name});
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
    const id = request.method === 'GET' ? (url.searchParams.get('run_id') ?? url.searchParams.get('run_uuid')) : (payload.run_id ?? payload.run_uuid);
    const alternate=request.method==='GET' ? url.searchParams.get('run_uuid') : payload.run_uuid;
    if (alternate!=null && alternate!==id) return invalid();
    if (!goodId(id)) return invalid();
    const action = request.method === 'GET' ? 'read' : 'write';
    const lifecycle=await lifecycleEnabled(db);
    const currentScope=lifecycle && action==='write' ? writableRunScope : runScope;
    const run = await db.prepare(`SELECT * FROM ${lifecycle?'runs_with_state':'runs'} WHERE run_id=? AND ${currentScope}`).bind(id,id,digest,now,action).first();
    if (!run) {
      if (path === 'metrics/get-history') return denied();
      const exists = await db.prepare('SELECT 1 AS found FROM runs WHERE run_id=?').bind(id).first();
      return exists ? denied() : error(404,'RESOURCE_DOES_NOT_EXIST','Run not found');
    }
    if (path === 'metrics/get-history') {
      const metric = url.searchParams.get('metric_key');
      const rawLimit = url.searchParams.get('max_results') || '1000';
      const token = url.searchParams.get('page_token') || '';
      const allowed=['run_id','run_uuid','metric_key','max_results','page_token'];
      if ([...url.searchParams.keys()].some(k=>!allowed.includes(k) || url.searchParams.getAll(k).length!==1) ||
          (url.searchParams.has('run_id') && url.searchParams.has('run_uuid') && url.searchParams.get('run_id')!==url.searchParams.get('run_uuid')) ||
          (url.searchParams.has('page_token') && !token) ||
          !goodText(metric,250) || !/^[1-9][0-9]*$/.test(rawLimit) || Number(rawLimit)>25000) return invalid();
      const pageLimit=Math.min(Number(rawLimit),1000);
      if (typeof cursorKey !== 'string' || !/^[0-9a-f]{64}$/.test(cursorKey)) return error(503,'TEMPORARILY_UNAVAILABLE','Search unavailable');
      const key=await crypto.subtle.importKey('raw',Uint8Array.from(cursorKey.match(/../g),b=>parseInt(b,16)),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
      const signed=s=>new TextEncoder().encode(s+'.'+digest);
      const query=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([id,metric,Number(rawLimit)])))),b=>b.toString(16).padStart(2,'0')).join('');
      let after=null;
      if (token) {
        try {
          const parts=token.split('.');
          if (parts.length!==2) return invalid();
          const [encoded,mac]=parts;
          if (!encoded || encoded.length>2048 || !/^[a-f0-9]{64}$/.test(mac||'') || !await crypto.subtle.verify('HMAC',key,Uint8Array.from(mac.match(/../g),b=>parseInt(b,16)),signed(encoded))) return invalid();
          const state=JSON.parse(atob(encoded));
          if (state.query!==query || !Array.isArray(state.after) || state.after.length!==4 || !state.after.every(Number.isFinite)) return invalid();
          after=state.after;
        } catch { return invalid(); }
      }
      const rows = (await db.prepare(`SELECT rowid AS cursor,key,value,timestamp,step FROM run_metrics WHERE run_id=? AND key=? AND (? IS NULL OR (timestamp,step,value,rowid)>(?,?,?,?)) AND ${runScope} ORDER BY timestamp,step,value,rowid LIMIT ?`).bind(id,metric,after?.[0]??null,...(after??[0,0,0,0]),id,digest,now,'read',pageLimit+1).all()).results;
      if (!await db.prepare(`SELECT 1 WHERE ${runScope}`).bind(id,digest,Math.floor(Date.now()/1000),'read').first()) return denied();
      const page=rows.slice(0,pageLimit), body={metrics:page.map(({cursor,...entry})=>entry)};
      if (rows.length>page.length) {
        const last=page.at(-1);
        const encoded=btoa(JSON.stringify({query,after:[last.timestamp,last.step,last.value,last.cursor]}));
        const mac=await crypto.subtle.sign('HMAC',key,signed(encoded));
        body.next_page_token=encoded+'.'+Array.from(new Uint8Array(mac),b=>b.toString(16).padStart(2,'0')).join('');
      }
      return Response.json(body,{headers:{'cache-control':'private, no-store'}});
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
        statements.push(db.prepare(`INSERT INTO lineage_datasets SELECT r.experiment_id,?,?,? FROM runs r WHERE r.run_id=? AND ${currentScope} ON CONFLICT DO NOTHING`).bind(d.dataset.name,d.dataset.digest,JSON.stringify(d.dataset),id,id,digest,now,'write'));
        statements.push(db.prepare(`INSERT INTO run_dataset_inputs SELECT r.run_id,r.experiment_id,?,?,? FROM runs r WHERE r.run_id=? AND ${currentScope} ON CONFLICT DO NOTHING`).bind(d.dataset.name,d.dataset.digest,JSON.stringify(d.tags || []),id,id,digest,now,'write'));
      }
      if (statements.length) {
        await db.batch(statements);
        if (!await db.prepare(`SELECT 1 WHERE ${currentScope}`).bind(id,digest,now,'write').first()) return denied();
      }
      return Response.json({});
    }
    if (path === 'runs/outputs') {
      if (!Array.isArray(payload.models) || payload.models.length > 100 || payload.models.some(m => !goodId(m.model_id) || !Number.isSafeInteger(Number(m.step)))) return invalid();
      if (payload.models.length) {
        const result=await db.prepare(`INSERT INTO run_model_outputs(run_id,model_id,step)
          SELECT ?,CASE WHEN EXISTS (SELECT 1 FROM logged_models WHERE model_id=json_extract(j.value,'$.model_id') AND source_run_id=?) THEN json_extract(j.value,'$.model_id') ELSE NULL END,
          CAST(json_extract(j.value,'$.step') AS INTEGER) FROM json_each(?) j WHERE ${currentScope} ON CONFLICT DO NOTHING`)
          .bind(id,id,JSON.stringify(payload.models),id,digest,now,'write').run();
        if (!result.success) return invalid();
        if (!result.meta.changes && !await db.prepare(`SELECT 1 WHERE ${currentScope}`).bind(id,digest,now,'write').first()) return denied();
      }
      return Response.json({});
    }
    if (!goodText(payload.key,250)) return invalid();
    if (path === 'runs/log-metric') {
      const value = Number(payload.value), timestamp = Number(payload.timestamp), step = Number(payload.step ?? 0);
      if (!Number.isFinite(value) || !Number.isSafeInteger(timestamp) || !Number.isSafeInteger(step)) return invalid();
      // A duplicate finite sample is a successful retry, not another history row.
      const result = await db.prepare(`INSERT INTO run_metrics SELECT ?,?,?,?,? WHERE ${currentScope}
        AND NOT EXISTS (SELECT 1 FROM run_metrics WHERE run_id=? AND key=? AND value=? AND timestamp=? AND step=?)`)
        .bind(id,payload.key,value,timestamp,step,id,digest,now,action,id,payload.key,value,timestamp,step).run();
      if (result.meta.changes) return Response.json({});
      const duplicate = await db.prepare(`SELECT 1 AS found FROM run_metrics WHERE run_id=? AND key=? AND value=? AND timestamp=? AND step=? AND ${currentScope}`)
        .bind(id,payload.key,value,timestamp,step,id,digest,now,action).first();
      return duplicate ? Response.json({}) : denied();
    }
    if (typeof payload.value !== 'string' || payload.value.length > 6000) return invalid();
    if (path==='runs/set-tag' && payload.key==='mlflow.runName' && !goodText(payload.value,250)) return invalid();
    const table = path === 'runs/log-parameter' ? 'run_params' : 'run_tags';
    const conflict = path === 'runs/log-parameter' ? 'DO NOTHING' : 'DO UPDATE SET value=excluded.value';
    const result = await db.prepare(`INSERT INTO ${table} SELECT ?,?,? WHERE ${currentScope}
      ON CONFLICT(run_id,key) ${conflict}`).bind(id,payload.key,payload.value,id,digest,now,action).run();
    if (!result.meta.changes && table === 'run_params') {
      const current = await db.prepare(`SELECT value FROM run_params WHERE run_id=? AND key=? AND ${currentScope}`)
        .bind(id,payload.key,id,digest,now,action).first();
      if (!current) return denied();
      if (current.value !== payload.value) return invalid();
      return Response.json({});
    }
    return result.meta.changes ? Response.json({}) : denied();
  } catch (e) {
    if (/immutable parameter|logged model pinned|inactive logged model|inactive experiment/.test(String(e))) return invalid();
    if (['experiments/create','experiments/update'].includes(path) && (String(e).includes('UNIQUE constraint failed') || String(e).includes('experiment name exists'))) return error(400,'RESOURCE_ALREADY_EXISTS','Experiment already exists');
    if (path === 'runs/outputs' && String(e).includes('NOT NULL constraint failed')) return invalid();
    return error(503,'TEMPORARILY_UNAVAILABLE','Core unavailable');
  }
}

const writableRunScope = `EXISTS (SELECT 1 FROM runs_with_state r JOIN permissions p ON p.experiment_id=r.experiment_id
  JOIN credentials c ON c.id=p.credential_id WHERE r.run_id=? AND c.digest=? AND c.revoked=0
  AND c.expires_at>max(?,unixepoch()) AND p.action=? AND r.lifecycle_stage='active')`;
const readableRunExperiment = `EXISTS (SELECT 1 FROM permissions p JOIN credentials c ON c.id=p.credential_id
  WHERE p.experiment_id=r.experiment_id AND p.action='read' AND c.digest=? AND c.revoked=0 AND c.expires_at>unixepoch())`;
const only = (object,keys) => object && typeof object==='object' && !Array.isArray(object) &&
  Object.keys(object).every(key=>keys.includes(key));
function pairs(list, maxLength=6000) {
  return Array.isArray(list) && list.length<=100 &&
    list.every(pair=>only(pair,['key','value']) && goodText(pair.key,250) &&
      !pair.key.includes('\0') && typeof pair.value==='string' && pair.value.length<=maxLength) &&
    new Set(list.map(pair=>pair.key)).size===list.length;
}
function batchMetric(metric) {
  if (!only(metric,['key','value','step','timestamp']) || !goodText(metric.key,250) ||
      !Number.isFinite(metric.value)) return null;
  const integer=value=>typeof value==='number' || (typeof value==='string' && /^-?[0-9]+$/.test(value));
  if (!integer(metric.timestamp) || !integer(metric.step ?? 0)) return null;
  const timestamp=Number(metric.timestamp),step=Number(metric.step ?? 0);
  return Number.isSafeInteger(timestamp) && Number.isSafeInteger(step) ? {...metric,timestamp,step} : null;
}
async function runMutation(db,digest,path,payload) {
  const id=payload.run_id ?? payload.run_uuid;
  if (!goodId(id) || (payload.run_uuid!==undefined && payload.run_uuid!==id)) return invalid();
  const access=[id,digest,Math.floor(Date.now()/1000),'write'];
  if (path==='runs/delete' || path==='runs/restore') {
    if (!only(payload,['run_id'])) return invalid();
    const next=path==='runs/delete' ? 'deleted' : 'active';
    const result=await db.prepare(`UPDATE run_lifecycle SET lifecycle_stage=?
      WHERE run_id=? AND EXISTS (SELECT 1 FROM runs_with_state r JOIN permissions p
        ON p.experiment_id=r.experiment_id JOIN credentials c ON c.id=p.credential_id
        WHERE r.run_id=? AND c.digest=? AND c.revoked=0 AND c.expires_at>max(?,unixepoch())
          AND p.action=? AND r.experiment_stage='active') RETURNING run_id`)
      .bind(next,id,...access).first();
    return result ? Response.json({}) : denied();
  }
  if (path==='runs/update') {
    const {status,end_time,run_name}=payload;
    if (!only(payload,['run_id','run_uuid','status','end_time','run_name']) ||
        (status!==undefined && !['SCHEDULED','RUNNING','FINISHED','FAILED','KILLED'].includes(status)) ||
        (end_time!==undefined && (!/^[0-9]+$/.test(String(end_time)) || !Number.isSafeInteger(Number(end_time)))) ||
        (run_name!==undefined && !goodText(run_name,250))) return invalid();
    const row=await db.prepare(`INSERT INTO run_update
      SELECT r.run_id,r.experiment_id,r.user_id,r.start_time,coalesce(?,r.run_name),coalesce(?,r.status),
        CASE WHEN ?='RUNNING' THEN NULL ELSE coalesce(?,r.end_time) END,r.lifecycle_stage
      FROM runs_with_state r WHERE r.run_id=? AND ${writableRunScope} AND ${readableRunExperiment}
      RETURNING *`).bind(run_name??null,status??null,status??null,end_time===undefined?null:Number(end_time),
        id,...access,digest).first();
    if (!row) return denied();
    return Response.json({run_info:runInfo(row)});
  }
  if (path==='runs/delete-tag') {
    if (!only(payload,['run_id','key']) || !goodText(payload.key,250)) return invalid();
    const removed=await db.prepare(`DELETE FROM run_tags WHERE run_id=? AND key=? AND ${writableRunScope} RETURNING key`)
      .bind(id,payload.key,...access).first();
    if (removed) return Response.json({});
    if (!await db.prepare(`SELECT 1 WHERE ${writableRunScope}`).bind(...access).first()) return denied();
    return error(404,'RESOURCE_DOES_NOT_EXIST','Tag not found');
  }
  const {metrics=[],params=[],tags=[]}=payload;
  if (!only(payload,['run_id','metrics','params','tags']) || !pairs(params) || !pairs(tags) ||
      !Array.isArray(metrics) || metrics.length+params.length+tags.length>1000) return invalid();
  if (tags.some(tag=>tag.key==='mlflow.runName' && !goodText(tag.value,250))) return invalid();
  const samples=metrics.map(batchMetric);
  if (samples.includes(null)) return invalid();
  const batch=await db.prepare(`INSERT INTO run_batch SELECT ?,?,?,? WHERE ${writableRunScope} RETURNING run_id`)
    .bind(id,JSON.stringify(params),JSON.stringify(tags),JSON.stringify(samples),...access).first();
  return batch ? Response.json({}) : denied();
}


// Model tags derived from Registry are never accepted from an SDK request.
// Resolve associations and both sets of grants in the same read snapshot.
const modelRows = `SELECT m.*,s.status,s.updated_at,s.model_type,s.tags,s.params,
  (SELECT json_group_array(json_object('name',name,'version',CAST(version AS TEXT)))
    FROM (SELECT v.name,v.version FROM model_versions v WHERE v.model_id=m.model_id AND EXISTS (
      SELECT 1 FROM model_permissions p JOIN credentials c ON c.id=p.credential_id
      WHERE p.name=v.name AND p.action='read' AND c.digest=? AND c.revoked=0 AND c.expires_at>unixepoch())
      ORDER BY v.name,v.version)) AS versions
  FROM logged_models m JOIN logged_model_state s USING(model_id)
  JOIN runs_with_state r ON r.run_id=m.source_run_id AND r.experiment_id=m.experiment_id
  WHERE EXISTS (SELECT 1 FROM permissions p JOIN credentials c ON c.id=p.credential_id
    WHERE p.experiment_id=m.experiment_id AND p.action='read' AND c.digest=? AND c.revoked=0 AND c.expires_at>unixepoch())`;
const modelWriteScope = `EXISTS (SELECT 1 FROM logged_models m JOIN runs_with_state r
    ON r.run_id=m.source_run_id AND r.experiment_id=m.experiment_id
  JOIN permissions p ON p.experiment_id=m.experiment_id JOIN credentials c ON c.id=p.credential_id
  WHERE m.model_id=? AND r.lifecycle_stage='active' AND p.action='write'
    AND c.digest=? AND c.revoked=0 AND c.expires_at>unixepoch())`;
const canReadModel = `EXISTS (SELECT 1 FROM permissions p JOIN credentials c ON c.id=p.credential_id
  WHERE p.experiment_id=? AND p.action='read' AND c.digest=? AND c.revoked=0 AND c.expires_at>unixepoch())`;
const toPairs = json=>Object.entries(JSON.parse(json)).map(([key,value])=>({key,value}));
const fromPairs = rows=>JSON.stringify(Object.fromEntries(rows.map(({key,value})=>[key,value])));
const validModelTags = tags=>pairs(tags) && !tags.some(tag=>tag.key==='mlflow.modelVersions');
function asModel(row) {
  const tags=toPairs(row.tags);
  if (row.versions!=='[]') tags.push({key:'mlflow.modelVersions',value:row.versions});
  return {info:{experiment_id:row.experiment_id,model_id:row.model_id,name:row.name,
      artifact_uri:`mlflow-artifacts:/experiments/${row.experiment_id}/runs/${row.source_run_id}/artifacts/${row.directory}`,
      creation_timestamp_ms:row.created_at,last_updated_timestamp_ms:row.updated_at,
      source_run_id:row.source_run_id,status:row.status,tags,...(row.model_type ? {model_type:row.model_type} : {})},
    data:{params:toPairs(row.params),metrics:[]}};
}

async function loggedModels(request,db,digest,path,payload,cursorKey) {
  if (path==='logged-models/search' && request.method==='POST') return searchModels(db,digest,payload,cursorKey);
  const [,modelId,subpath,rawTag] = path.split('/');
  if (payload.model_id!==undefined && modelId!==payload.model_id) return invalid();
  // MLflow 3.18 permits direct, authorized model reads even when the run
  // was soft-deleted. The model has an independent lifecycle.
  const read=async (id,allowDeleted=false)=>{
    const row=await db.prepare(`${modelRows} AND m.model_id=? AND (?=1 OR s.lifecycle_stage='active')`)
      .bind(digest,digest,id,allowDeleted?1:0).first();
    return row ? Response.json({model:asModel(row)}) : error(404,'RESOURCE_DOES_NOT_EXIST','Model not found');
  };
  if (request.method==='GET') return read(modelId,new URL(request.url).searchParams.get('allow_deleted')==='true');
  const now=Date.now();
  if (path==='logged-models') {
    const {experiment_id,source_run_id,tags=[],params=[],model_type,name}=payload;
    if (!only(payload,['experiment_id','source_run_id','tags','params','model_type','name']) ||
        !goodId(experiment_id) || !goodId(source_run_id) || !validModelTags(tags) || !pairs(params) ||
        (name!==undefined && !goodText(name,250)) || (model_type!==undefined && !goodText(model_type,250))) return invalid();
    const id='m-'+crypto.randomUUID().replaceAll('-','');
    const [created]=await db.batch([
      db.prepare(`INSERT INTO logged_models SELECT ?,r.experiment_id,r.run_id,?,?,? FROM runs_with_state r
        WHERE r.run_id=? AND r.experiment_id=? AND ${writableRunScope} AND ${canReadModel} RETURNING model_id`)
        .bind(id,name??id,`models/${id}/artifacts`,now,source_run_id,experiment_id,
          source_run_id,digest,Math.floor(now/1000),'write',experiment_id,digest),
      db.prepare('UPDATE logged_model_state SET tags=?,params=?,model_type=? WHERE model_id=?')
        .bind(fromPairs(tags),fromPairs(params),model_type??null,id),
    ]);
    return created.results.length ? read(id) : denied();
  }
  const guard=`WHERE model_id=? AND lifecycle_stage='active' AND ${modelWriteScope}`;
  const access=[modelId,modelId,digest];
  let operation;
  if (subpath==='params') {
    if (!only(payload,['model_id','params']) || !pairs(payload.params)) return invalid();
    const patch=fromPairs(payload.params);
    operation=db.prepare(`UPDATE logged_model_state SET params=json_patch(params,?),updated_at=? ${guard}
      AND NOT EXISTS (SELECT 1 FROM json_each(?) n JOIN json_each(logged_model_state.params) old
        ON old.key=n.key WHERE old.value<>n.value) RETURNING model_id`).bind(patch,now,...access,patch);
  } else if (subpath==='tags') {
    let patch;
    if (rawTag!==undefined) {
      let key;
      try {key=decodeURIComponent(rawTag);} catch {return invalid();}
      if (!only(payload,['model_id']) || !goodText(key,250) || key.includes('\0') || key==='mlflow.modelVersions') return invalid();
      patch=JSON.stringify({[key]:null});
    } else {
      if (!only(payload,['model_id','tags']) || !validModelTags(payload.tags)) return invalid();
      patch=fromPairs(payload.tags);
    }
    operation=db.prepare(`UPDATE logged_model_state SET tags=json_patch(tags,?),updated_at=? ${guard} RETURNING model_id`)
      .bind(patch,now,...access);
  } else if (request.method==='DELETE') {
    if (!only(payload,['model_id'])) return invalid();
    operation=db.prepare(`UPDATE logged_model_state SET lifecycle_stage='deleted',updated_at=? ${guard} RETURNING model_id`)
      .bind(now,...access);
  } else {
    if (!only(payload,['model_id','status']) || !['LOGGED_MODEL_READY','LOGGED_MODEL_UPLOAD_FAILED'].includes(payload.status)) return invalid();
    operation=db.prepare(`UPDATE logged_model_state SET status=?,updated_at=? ${guard}
      AND status IN ('LOGGED_MODEL_PENDING',?) AND ${canReadModel.replace('experiment_id=?','experiment_id=(SELECT experiment_id FROM logged_models WHERE model_id=?)')}
      RETURNING model_id`).bind(payload.status,now,...access,payload.status,modelId,digest);
  }
  if (!await operation.first()) {
    if (await db.prepare(`SELECT 1 FROM logged_model_state ${guard}`).bind(...access).first()) return invalid();
    return denied();
  }
  return !subpath && request.method==='PATCH' ? read(modelId) : Response.json({});
}

async function searchModels(db,digest,payload,cursorKey) {
  const {experiment_ids:ids,filter='',page_token:token='',max_results=100}=payload;
  const limit=Number(max_results);
  if (!only(payload,['experiment_ids','filter','page_token','max_results']) || !Array.isArray(ids) ||
      ids.length>100 || ids.some(id=>!goodId(id)) || new Set(ids).size!==ids.length ||
      !Number.isSafeInteger(limit) || limit<1 || limit>1000 || typeof filter!=='string' || typeof token!=='string') return invalid();
  const name=filter ? /^(?:attributes\.)?name\s*=\s*'([^'\\]{1,250})'$/.exec(filter) : null;
  if (filter && !name) return invalid();
  if (!ids.length) return Response.json({models:[]});
  if (!/^[a-f0-9]{64}$/.test(cursorKey??'')) return error(503,'TEMPORARILY_UNAVAILABLE','Search unavailable');
  const key=await crypto.subtle.importKey('raw',Uint8Array.from(cursorKey.match(/../g),b=>parseInt(b,16)),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
  const signed=encoded=>new TextEncoder().encode(JSON.stringify(['logged-models',digest,ids,filter,limit,encoded]));
  let time=null,id='';
  if (token) {
    try {
      const [encoded,mac,...extra]=token.split('.');
      if (!encoded || encoded.length>512 || extra.length || !/^[a-f0-9]{64}$/.test(mac||'') ||
          !await crypto.subtle.verify('HMAC',key,Uint8Array.from(mac.match(/../g),b=>parseInt(b,16)),signed(encoded))) return invalid();
      [time,id]=JSON.parse(atob(encoded));
      if (!Number.isSafeInteger(time) || !goodId(id)) return invalid();
    } catch {return invalid();}
  }
  const size=Math.min(limit,25);
  const rows=(await db.prepare(`${modelRows} AND s.lifecycle_stage='active' AND r.lifecycle_stage='active'
    AND m.experiment_id IN (SELECT value FROM json_each(?)) AND (? IS NULL OR m.name=?)
    AND (? IS NULL OR m.created_at<? OR (m.created_at=? AND m.model_id>?))
    ORDER BY m.created_at DESC,m.model_id LIMIT ?`)
    .bind(digest,digest,JSON.stringify(ids),name?.[1]??null,name?.[1]??null,time,time,time,id,size+1).all()).results;
  const result={models:rows.slice(0,size).map(asModel)};
  if (rows.length>size) {
    const last=rows[size-1],encoded=btoa(JSON.stringify([last.created_at,last.model_id]));
    const mac=await crypto.subtle.sign('HMAC',key,signed(encoded));
    result.next_page_token=encoded+'.'+Array.from(new Uint8Array(mac),b=>b.toString(16).padStart(2,'0')).join('');
  }
  return Response.json(result,{headers:{'cache-control':'private, no-store'}});
}
