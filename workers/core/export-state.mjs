// Private ledger primitive. Caller must authenticate and authorize every operation.
// Read and export grants are the explicitly local fixture authority profile.
const readyAuthority=`json_type(request_json,'$.bounds.experimentIds')='array'
  AND json_array_length(request_json,'$.bounds.experimentIds') BETWEEN 1 AND 32
  AND EXISTS (SELECT 1 FROM credentials c WHERE c.id=export_jobs.principal AND c.revoked=0 AND c.expires_at>?)
  AND NOT EXISTS (SELECT 1 FROM json_each(request_json,'$.bounds.experimentIds') scope WHERE NOT EXISTS (
    SELECT 1 FROM permissions p WHERE p.credential_id=export_jobs.principal AND p.experiment_id=scope.value AND p.action='read'
  ) OR NOT EXISTS (SELECT 1 FROM permissions p WHERE p.credential_id=export_jobs.principal AND p.experiment_id=scope.value AND p.action='export'))`;
export function exportState(db) {
  const read = async id => {
    const row = await db.prepare('SELECT * FROM export_jobs WHERE id=?').bind(id).first();
    if (!row) return null;
    return {...JSON.parse(row.request_json), id:row.id, principal:row.principal, status:row.status,
      fence:row.fence, claimOwner:row.claim_owner, claimExpires:row.claim_expires,
      manifest:row.manifest_json ? JSON.parse(row.manifest_json) : null};
  };
  return {
    get:read,
    async admit({principal, requestId, bounds, fields, maxPages}) {
      if (!principal || !requestId || !Array.isArray(fields) || !bounds || !Number.isSafeInteger(maxPages) || maxPages < 1) throw Error('invalid request');
      const request = JSON.stringify({bounds, fields, maxPages});
      const id = crypto.randomUUID();
      await db.prepare("INSERT INTO export_jobs (id,principal,request_id,request_json,status) VALUES (?,?,?,?,'pending') ON CONFLICT(principal,request_id) DO NOTHING").bind(id,principal,requestId,request).run();
      const row = await db.prepare('SELECT id,request_json FROM export_jobs WHERE principal=? AND request_id=?').bind(principal,requestId).first();
      if (!row || row.request_json !== request) throw Error('request conflict');
      return read(row.id);
    },
    async claim(id, owner, now, ttl) {
      if (!owner || !Number.isSafeInteger(now) || !Number.isSafeInteger(ttl) || ttl < 1) throw Error('invalid claim');
      const result = await db.prepare("UPDATE export_jobs SET status='running', fence=fence+1, claim_owner=?, claim_expires=? WHERE id=? AND status<>'ready' AND (claim_owner IS NULL OR claim_expires<=?) AND NOT EXISTS (SELECT 1 FROM export_abandoned a WHERE a.job_id=export_jobs.id)").bind(owner,now+ttl,id,now).run();
      return result.meta.changes === 1 ? read(id) : null;
    },
    async assertClaim(id, owner, fence, now) {
      const row = await db.prepare("SELECT id FROM export_jobs WHERE id=? AND status='running' AND claim_owner=? AND fence=? AND claim_expires>?").bind(id,owner,fence,now).first();
      if (!row) throw Error('claim lost');
    },
    async getIntent(id, ordinal) {
      const row = await db.prepare('SELECT envelope_json FROM export_page_intents WHERE job_id=? AND ordinal=?').bind(id,ordinal).first();
      return row?.envelope_json ?? null;
    },
    async putIntent(id, ordinal, envelope, owner, fence, now) {
      await db.prepare(`INSERT OR IGNORE INTO export_page_intents (job_id,ordinal,envelope_json) SELECT id,?,? FROM export_jobs WHERE id=? AND status='running' AND claim_owner=? AND fence=? AND claim_expires>? AND NOT EXISTS (SELECT 1 FROM export_chunks c WHERE c.job_id=export_jobs.id AND c.ordinal=?) AND ${readyAuthority}`).bind(ordinal,envelope,id,owner,fence,now,ordinal,now).run();
      const saved = await db.prepare(`SELECT i.envelope_json FROM export_page_intents i JOIN export_jobs ON export_jobs.id=i.job_id WHERE i.job_id=? AND i.ordinal=? AND export_jobs.status='running' AND export_jobs.claim_owner=? AND export_jobs.fence=? AND export_jobs.claim_expires>? AND ${readyAuthority}`).bind(id,ordinal,owner,fence,now,now).first();
      if (saved) return saved.envelope_json;
      const committed = await db.prepare(`SELECT c.job_id FROM export_chunks c JOIN export_jobs ON export_jobs.id=c.job_id WHERE c.job_id=? AND c.ordinal=? AND export_jobs.status='running' AND export_jobs.claim_owner=? AND export_jobs.fence=? AND export_jobs.claim_expires>? AND ${readyAuthority}`).bind(id,ordinal,owner,fence,now,now).first();
      if (committed) return null;
      throw Error('claim lost or access revoked');
    },
    // Private primitive: caller authenticates principal. An expired job is
    // tombstoned permanently before its remaining page data is removed.
    async abandonExpired(principal, now, limit) {
      if (!principal || !Number.isSafeInteger(now) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw Error('invalid cleanup');
      const result = await db.prepare(`INSERT OR IGNORE INTO export_abandoned(job_id) SELECT id FROM export_jobs WHERE principal=? AND status='running' AND claim_expires<=? AND NOT EXISTS (SELECT 1 FROM export_abandoned a WHERE a.job_id=export_jobs.id) ORDER BY claim_expires,id LIMIT ?`).bind(principal,now,limit).run();
      return result.meta.changes;
    },
    async getChunk(id, ordinal) {
      const row = await db.prepare('SELECT receipt_json FROM export_chunks WHERE job_id=? AND ordinal=?').bind(id,ordinal).first();
      return row ? JSON.parse(row.receipt_json) : null;
    },
    async commitChunk(id, ordinal, item, owner, fence, now) {
      if (!Number.isSafeInteger(ordinal) || ordinal < 0 || !Number.isSafeInteger(item?.fence) || item?.key !== `${id}/attempts/${item.fence}/chunks/${ordinal}`) throw Error('invalid chunk receipt');
      const existing = await this.getChunk(id,ordinal);
      if (existing) {
        await this.assertClaim(id,owner,fence,now);
        if (JSON.stringify(existing) !== JSON.stringify(item)) throw Error('chunk receipt conflict');
        return;
      }
      const intent = await this.getIntent(id,ordinal);
      if (!intent) {
        await this.assertClaim(id,owner,fence,now);
        const committed = await this.getChunk(id,ordinal);
        if (committed && JSON.stringify(committed) === JSON.stringify(item)) return;
        throw Error(committed ? 'chunk receipt conflict' : 'intent missing');
      }
      if (JSON.parse(intent).fence !== item.fence) throw Error('intent missing');
      const json = JSON.stringify(item);
      const result = await db.prepare("INSERT OR IGNORE INTO export_chunks (job_id,ordinal,receipt_json) SELECT id,?,? FROM export_jobs WHERE id=? AND status='running' AND claim_owner=? AND fence=? AND claim_expires>?").bind(ordinal,json,id,owner,fence,now).run();
      if (result.meta.changes === 1) return;
      await this.assertClaim(id,owner,fence,now);
      const committed = await this.getChunk(id,ordinal);
      if (!committed || JSON.stringify(committed) !== json) throw Error('chunk receipt conflict');
    },
    async markReady(id, manifest, owner, fence, now) {
      const json = JSON.stringify(manifest);
      const result = await db.prepare(`UPDATE export_jobs SET status='ready', manifest_json=?, claim_owner=NULL, claim_expires=NULL WHERE id=? AND status='running' AND claim_owner=? AND fence=? AND claim_expires>? AND ${readyAuthority}`).bind(json,id,owner,fence,now,now).run();
      if (result.meta.changes === 1) return true;
      const existing = await db.prepare(`SELECT manifest_json FROM export_jobs WHERE id=? AND status='ready' AND ${readyAuthority}`).bind(id,now).first();
      if (existing?.manifest_json === json) return true;
      throw Error('claim lost');
    },
  };
}
