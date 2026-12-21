import {timingSafeEqual} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {permitTransportStart} from './hook-state.mjs';

async function permitBody(request) {
  const reader=request.body?.getReader();
  if (!reader) return null;
  const chunks=[];
  let size=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) return JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)));
      size+=value.byteLength;
      if (size>1024) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
}

// Expose only through a private service binding dedicated to this transport.
// The transport must verify its own committed start and lease before and after
// requesting this permit. A queue hint or public HTTP route is not authority.
export function transportPermitService(db, scope, token, verifyStart) {
  return {async fetch(request) {
    const url = new URL(request.url);
    if (url.href !== 'https://tenjin-permit.example.invalid/start' || request.method !== 'POST') return new Response(null,{status:404});
    const bearer=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get('authorization') ?? '')?.[1];
    if (!/^[A-Za-z0-9_-]{43}$/.test(token ?? '') || !bearer || !timingSafeEqual(Buffer.from(token),Buffer.from(bearer)) || typeof verifyStart !== 'function') return new Response(null,{status:403});
    let body;
    try {body=await permitBody(request);} catch {return new Response(null,{status:400});}
    if (!body || Object.keys(body).sort().join(',') !== 'epoch,id,scope' || body.scope !== scope ||
        typeof body.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(body.id) ||
        !Number.isSafeInteger(body.epoch) || body.epoch < 1) return new Response(null,{status:400});
    const row=await db.prepare('SELECT * FROM hook_receipts WHERE delivery_id=? AND transport_scope=?').bind(body.id,scope).first();
    if (!row || row.generation!==0 || row.outcome!=='pending') return new Response(null,{status:403});
    try { if (await verifyStart(scope,body.id,body.epoch,row) !== true) return new Response(null,{status:403}); } catch {return new Response(null,{status:503});}
    const allowed=await permitTransportStart(db,scope,body.id,row.event_id,row.subscription_id,row.subscription_revision,row.generation,body.epoch);
    return new Response(null,{status:allowed ? 204 : 403});
  }};
}
