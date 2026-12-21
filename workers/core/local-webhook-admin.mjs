import { observed } from '../observability.mjs';

const invalid = () => Response.json({error_code:'INVALID_PARAMETER_VALUE',message:'Invalid request'},{status:400});
const denied = () => Response.json({error_code:'PERMISSION_DENIED',message:'Permission denied'},{status:403});
const missing = () => Response.json({error_code:'RESOURCE_DOES_NOT_EXIST',message:'Webhook not found'},{status:404});
const fields = 'webhook_id,name,description,events,status,creation_timestamp,last_updated_timestamp';
const encoder = new TextEncoder();
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,'0')).join('');
const project = row => ({
  webhook_id:row.webhook_id,name:row.name,description:row.description,events:JSON.parse(row.events),
  url:'https://receiver.invalid/tenjin-test',status:row.status,
  creation_timestamp:String(row.creation_timestamp),last_updated_timestamp:String(row.last_updated_timestamp),
});

// Only the local SDKAdmin service binds this Core entry point. Commands
// carry a reference to a preinstalled fixture key, never signing material.
export default {
  fetch: observed('core','local_webhook_admin',async (request,env) => {
    try {
      const bearer = request.headers.get('authorization');
      if (!/^Bearer [A-Za-z0-9._~-]{16,256}$/.test(bearer)) return denied();
      const {operation,id,body,revision} = await request.json();
      if (!['create','get','list','update','delete','test','confirm'].includes(operation)) return invalid();
      const digest = hex(await crypto.subtle.digest('SHA-256',encoder.encode(bearer.slice(7))));
      const permission = ['test','confirm'].includes(operation) ? 'can_test' :
        ['create','update','delete'].includes(operation) ? 'can_write' : 'can_read';
      const allowed = `SELECT g.scope_id FROM local_webhook_grants g JOIN credentials c ON g.credential_id=c.id
        WHERE c.digest=? AND c.revoked=0 AND c.expires_at>unixepoch() AND g.can_read=1 AND g.${permission}=1`;
      const db = env.DB;
      const grant = await db.prepare(allowed).bind(digest).first();
      if (!grant) return denied();
      // Pin the initial scope and re-evaluate revocation in the operation
      // itself. A credential moved to another scope cannot cross the boundary.
      const scope = `scope_id=? AND scope_id=(${allowed}) AND deleted_timestamp IS NULL`;
      const auth = [grant.scope_id,digest];
      if (operation === 'list') {
        if (!env.CURSOR_KEY) return denied();
        const {limit,token} = body;
        const key = await crypto.subtle.importKey('raw',encoder.encode(env.CURSOR_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
        const signed = offset => encoder.encode(JSON.stringify(['hooks-v1',digest,grant.scope_id,limit,offset]));
        let offset = 0;
        if (token !== null) {
          if (!/^[1-9][0-9]{0,8}\.[a-f0-9]{64}$/.test(token)) return invalid();
          const [value,signature] = token.split('.');
          offset = Number(value);
          if (!await crypto.subtle.verify('HMAC',key,Uint8Array.from(signature.match(/../g),v => parseInt(v,16)),signed(offset))) return invalid();
        }
        const rows = (await db.prepare(`SELECT ${fields} FROM local_webhook_configs WHERE ${scope}
          ORDER BY creation_timestamp DESC,webhook_id ASC LIMIT ? OFFSET ?`).bind(...auth,limit+1,offset).all()).results;
        const result = {webhooks:rows.slice(0,limit).map(project)};
        if (rows.length > limit) result.next_page_token = (offset+limit)+'.'+hex(await crypto.subtle.sign('HMAC',key,signed(offset+limit)));
        return Response.json(result);
      }
      const now = Date.now();
      if (operation === 'create') {
        const row = await db.prepare(`INSERT INTO local_webhook_configs
          (webhook_id,scope_id,name,description,events,status,key_ref,creation_timestamp,last_updated_timestamp)
          SELECT ?,?,?,?,?,?,?,?,? WHERE ?=(${allowed}) RETURNING ${fields}`)
          .bind(crypto.randomUUID(),grant.scope_id,body.name,body.description ?? '',JSON.stringify(body.events),
            body.status ?? 'ACTIVE',body.key_ref ?? null,now,now,...auth).first();
        return row ? Response.json({webhook:project(row)}) : denied();
      }
      if (operation === 'update') {
        const row = await db.prepare(`UPDATE local_webhook_configs SET name=coalesce(?,name),description=coalesce(?,description),
          events=coalesce(?,events),status=coalesce(?,status),key_ref=coalesce(?,key_ref),revision=revision+1,last_updated_timestamp=?
          WHERE webhook_id=? AND ${scope} RETURNING ${fields}`)
          .bind(body.name ?? null,body.description ?? null,body.events ? JSON.stringify(body.events) : null,
            body.status ?? null,body.key_ref ?? null,now,id,...auth).first();
        return row ? Response.json({webhook:project(row)}) : missing();
      }
      if (operation === 'delete') {
        const row = await db.prepare(`UPDATE local_webhook_configs SET deleted_timestamp=?,revision=revision+1,key_ref=NULL
          WHERE webhook_id=? AND ${scope} RETURNING webhook_id`).bind(now,id,...auth).first();
        return row ? Response.json({}) : missing();
      }
      if (operation === 'confirm') {
        const current = await db.prepare(`SELECT 1 FROM local_webhook_configs WHERE webhook_id=? AND revision=? AND ${scope}`)
          .bind(id,revision,...auth).first();
        return current ? Response.json({}) : denied();
      }
      const row = await db.prepare(`SELECT ${fields},revision,key_ref FROM local_webhook_configs
        WHERE webhook_id=? AND ${scope}`).bind(id,...auth).first();
      if (!row) return missing();
      if (operation === 'test') return Response.json({event:JSON.parse(row.events)[0],revision:row.revision,key_ref:row.key_ref});
      return Response.json({webhook:project(row)});
    } catch {
      return Response.json({error_code:'TEMPORARILY_UNAVAILABLE',message:'Webhook state unavailable'},{status:503});
    }
  }),
};
