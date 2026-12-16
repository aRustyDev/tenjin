// Private ledger primitive. Caller must authenticate and authorize every operation.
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
      const result = await db.prepare("UPDATE export_jobs SET status='running', fence=fence+1, claim_owner=?, claim_expires=? WHERE id=? AND status<>'ready' AND (claim_owner IS NULL OR claim_expires<=?)").bind(owner,now+ttl,id,now).run();
      return result.meta.changes === 1 ? read(id) : null;
    },
    async assertClaim(id, owner, fence, now) {
      const row = await db.prepare("SELECT id FROM export_jobs WHERE id=? AND status='running' AND claim_owner=? AND fence=? AND claim_expires>?").bind(id,owner,fence,now).first();
      if (!row) throw Error('claim lost');
    },
    async getChunk(id, ordinal) {
      const row = await db.prepare('SELECT receipt_json FROM export_chunks WHERE job_id=? AND ordinal=?').bind(id,ordinal).first();
      return row ? JSON.parse(row.receipt_json) : null;
    },
    async commitChunk(id, ordinal, item, owner, fence, now) {
      if (!Number.isSafeInteger(ordinal) || ordinal < 0 || item?.fence !== fence || item?.key !== `${id}/attempts/${fence}/chunks/${ordinal}`) throw Error('invalid chunk receipt');
      const json = JSON.stringify(item);
      const result = await db.prepare("INSERT OR IGNORE INTO export_chunks (job_id,ordinal,receipt_json) SELECT id,?,? FROM export_jobs WHERE id=? AND status='running' AND claim_owner=? AND fence=? AND claim_expires>?").bind(ordinal,json,id,owner,fence,now).run();
      if (result.meta.changes === 1) return;
      await this.assertClaim(id,owner,fence,now);
      const existing = await this.getChunk(id,ordinal);
      if (!existing || JSON.stringify(existing) !== json) throw Error('chunk receipt conflict');
    },
    async markReady(id, manifest, owner, fence, now) {
      const json = JSON.stringify(manifest);
      const result = await db.prepare("UPDATE export_jobs SET status='ready', manifest_json=?, claim_owner=NULL, claim_expires=NULL WHERE id=? AND status='running' AND claim_owner=? AND fence=? AND claim_expires>?").bind(json,id,owner,fence,now).run();
      if (result.meta.changes === 1) return true;
      const existing = await read(id);
      if (existing?.status === 'ready' && JSON.stringify(existing.manifest) === json) return true;
      throw Error('claim lost');
    },
  };
}
