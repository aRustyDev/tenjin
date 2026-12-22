// Private fixture service. No public Gateway route is registered for it.
// The caller must pass a verified service binding and an end-user bearer.
const enc=new TextEncoder();
const fieldsAllowed=new Set(['id','run_id','experiment_id','user_id','start_time','run_name']);
const tokenPattern=/^Bearer ([A-Za-z0-9._~-]{16,256})$/;
export async function tokenDigest(header) {
  const match=tokenPattern.exec(header ?? '');
  if (!match) return null;
  const hash=await crypto.subtle.digest('SHA-256',enc.encode(match[1]));
  return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
}
// Every experiment in the frozen scope needs both read and export grants.
const permitted=`c.digest=? AND c.revoked=0 AND c.expires_at>? AND NOT EXISTS (
  SELECT 1 FROM json_each(?) scope WHERE NOT EXISTS (
    SELECT 1 FROM permissions p WHERE p.credential_id=c.id AND p.experiment_id=scope.value AND p.action='read'
  ) OR NOT EXISTS (
    SELECT 1 FROM permissions p WHERE p.credential_id=c.id AND p.experiment_id=scope.value AND p.action='export'
  ))`;

export function exportAccess(db,clock) {
  return {async fetch(request) {
    const digest=await tokenDigest(request.headers.get('authorization'));
    if (!digest) return new Response(null,{status:401});
    const url=new URL(request.url);
    if (request.method==='POST' && url.pathname==='/internal/export/admit') {
      let body;
      try {body=await request.json();} catch {return new Response(null,{status:400});}
      const {requestId,bounds,fields,maxPages}=body ?? {};
      const ids=bounds?.experimentIds;
      if (typeof requestId!=='string' || !/^[A-Za-z0-9_-]{1,128}$/.test(requestId) || !Array.isArray(ids) || ids.length<1 || ids.length>32 ||
          ids.some(id=>typeof id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(id)) || new Set(ids).size!==ids.length ||
          Object.hasOwn(bounds,'upper') || Object.keys(bounds).some(key=>key!=='experimentIds') || !Array.isArray(fields) || !fields.length ||
          fields.some(v=>!fieldsAllowed.has(v)) || new Set(fields).size!==fields.length || !Number.isSafeInteger(maxPages) || maxPages<1 || maxPages>1000) return new Response(null,{status:400});
      const json=JSON.stringify({bounds,fields,maxPages});
      if (enc.encode(json).byteLength>16384) return new Response(null,{status:400});
      const scope=JSON.stringify(ids), now=clock(), id=crypto.randomUUID();
      await db.prepare(`INSERT OR IGNORE INTO export_jobs(id,principal,request_id,request_json,status)
        SELECT ?,c.id,?,json_set(?,'$.bounds.upper',COALESCE((SELECT MAX(sequence) FROM export_run_sequences),0)),'pending' FROM credentials c WHERE ${permitted}`).bind(id,requestId,json,digest,now,scope).run();
      const row=await db.prepare(`SELECT j.id,j.status,json_remove(j.request_json,'$.bounds.upper') AS request_json FROM export_jobs j JOIN credentials c ON c.id=j.principal
        WHERE j.request_id=? AND ${permitted}`).bind(requestId,digest,clock(),scope).first();
      if (!row) return new Response(null,{status:403});
      if (row.request_json!==json) return new Response(null,{status:409});
      return Response.json({id:row.id,status:row.status},{headers:{'cache-control':'no-store'}});
    }
    const page=/^\/internal\/export\/page\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (request.method==='POST' && page) {
      let body;
      try {body=await request.json();} catch {return new Response(null,{status:400});}
      const cursor=body?.cursor;
      if (cursor!==null && (!Number.isSafeInteger(cursor) || cursor<0)) return new Response(null,{status:400});
      const accessSql=`SELECT j.request_json FROM export_jobs j JOIN credentials c ON c.id=j.principal
        WHERE j.id=? AND c.digest=? AND c.revoked=0 AND c.expires_at>?
        AND json_type(j.request_json,'$.bounds.experimentIds')='array'
        AND json_array_length(j.request_json,'$.bounds.experimentIds') BETWEEN 1 AND 32
        AND NOT EXISTS (SELECT 1 FROM json_each(j.request_json,'$.bounds.experimentIds') scope WHERE NOT EXISTS (
          SELECT 1 FROM permissions p WHERE p.credential_id=c.id AND p.experiment_id=scope.value AND p.action='read'
        ) OR NOT EXISTS (SELECT 1 FROM permissions p WHERE p.credential_id=c.id AND p.experiment_id=scope.value AND p.action='export'))`;
      const admission=await db.prepare(accessSql).bind(page[1],digest,clock()).first();
      if (!admission) return new Response(null,{status:404});
      const saved=JSON.parse(admission.request_json), selected=saved.fields, upper=saved.bounds?.upper;
      if (!Array.isArray(selected) || !selected.length || selected.some(v=>!fieldsAllowed.has(v)) || !Number.isSafeInteger(upper) || upper<0 || (cursor!==null && cursor>upper)) return new Response(null,{status:400});
      const query=`SELECT seq.sequence,r.run_id,r.experiment_id,r.user_id,r.start_time,r.run_name
        FROM runs r JOIN export_run_sequences seq ON seq.run_id=r.run_id JOIN export_jobs j ON j.id=? JOIN credentials c ON c.id=j.principal
        WHERE c.digest=? AND c.revoked=0 AND c.expires_at>? AND seq.sequence>? AND seq.sequence<=?
        AND r.experiment_id IN (SELECT value FROM json_each(j.request_json,'$.bounds.experimentIds'))
        AND NOT EXISTS (SELECT 1 FROM json_each(j.request_json,'$.bounds.experimentIds') scope WHERE NOT EXISTS (
          SELECT 1 FROM permissions p WHERE p.credential_id=c.id AND p.experiment_id=scope.value AND p.action='read'
        ) OR NOT EXISTS (SELECT 1 FROM permissions p WHERE p.credential_id=c.id AND p.experiment_id=scope.value AND p.action='export'))
        ORDER BY seq.sequence LIMIT 101`;
      const result=await db.prepare(query).bind(page[1],digest,clock(),cursor??0,upper).all();
      if (!await db.prepare(accessSql).bind(page[1],digest,clock()).first()) return new Response(null,{status:404});
      const items=result.results.slice(0,100), more=result.results.length>100;
      const rows=items.map(row=>Object.fromEntries(selected.map(field=>[field,field==='id'?row.run_id:row[field]])));
      return Response.json({rows,next:more?items.at(-1).sequence:null},{headers:{'cache-control':'no-store'}});
    }
    const match=/^\/internal\/export\/status\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (request.method==='GET' && match) {
      // Re-read the original scope inside the authorization statement.
      const row=await db.prepare(`SELECT j.id,j.status FROM export_jobs j JOIN credentials c ON c.id=j.principal
        WHERE j.id=? AND c.digest=? AND c.revoked=0 AND c.expires_at>?
        AND json_type(j.request_json,'$.bounds.experimentIds')='array'
        AND json_array_length(j.request_json,'$.bounds.experimentIds') BETWEEN 1 AND 32
        AND NOT EXISTS (
          SELECT 1 FROM json_each(j.request_json,'$.bounds.experimentIds') scope WHERE NOT EXISTS (
            SELECT 1 FROM permissions p WHERE p.credential_id=c.id AND p.experiment_id=scope.value AND p.action='read'
          ) OR NOT EXISTS (
            SELECT 1 FROM permissions p WHERE p.credential_id=c.id AND p.experiment_id=scope.value AND p.action='export'
          ))`).bind(match[1],digest,clock()).first();
      return row ? Response.json(row,{headers:{'cache-control':'no-store'}}) : new Response(null,{status:404});
    }
    return new Response(null,{status:404});
  }};
}
