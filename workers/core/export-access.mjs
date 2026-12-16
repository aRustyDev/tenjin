// Private fixture service. No public Gateway route is registered for it.
// The caller must pass a verified service binding and an end-user bearer.
const enc=new TextEncoder();
const tokenPattern=/^Bearer ([A-Za-z0-9._~-]{16,256})$/;
async function tokenDigest(header) {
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
          !Array.isArray(fields) || !fields.length || fields.some(v=>typeof v!=='string'||v.length>128) || !Number.isSafeInteger(maxPages) || maxPages<1 || maxPages>1000) return new Response(null,{status:400});
      const json=JSON.stringify({bounds,fields,maxPages});
      if (enc.encode(json).byteLength>16384) return new Response(null,{status:400});
      const scope=JSON.stringify(ids), now=clock(), id=crypto.randomUUID();
      await db.prepare(`INSERT OR IGNORE INTO export_jobs(id,principal,request_id,request_json,status)
        SELECT ?,c.id,?,?,'pending' FROM credentials c WHERE ${permitted}`).bind(id,requestId,json,digest,now,scope).run();
      const row=await db.prepare(`SELECT j.id,j.status,j.request_json FROM export_jobs j JOIN credentials c ON c.id=j.principal
        WHERE j.request_id=? AND ${permitted}`).bind(requestId,digest,clock(),scope).first();
      if (!row) return new Response(null,{status:403});
      if (row.request_json!==json) return new Response(null,{status:409});
      return Response.json({id:row.id,status:row.status},{headers:{'cache-control':'no-store'}});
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
