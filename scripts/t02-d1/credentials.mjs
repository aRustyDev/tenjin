// Fixture credentials for an isolated T02 database. No provider calls occur here.
import { randomBytes, createHash } from 'node:crypto';

export function prepareFixture({now = Math.floor(Date.now()/1000), lifetimeSeconds = 300} = {}) {
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isInteger(lifetimeSeconds) || lifetimeSeconds < 1 || lifetimeSeconds > 900) throw Error('invalid fixture lifetime');
  const suffix = randomBytes(16).toString('hex');
  const token = randomBytes(32).toString('base64url');
  return {token, digest:createHash('sha256').update(token).digest('hex'),
    credential_id:'t02-fixture-'+suffix, model_name:'t02-fixture-model-'+suffix,
    experiment_name:'t02-fixture-experiment-'+suffix, expires_at:now+lifetimeSeconds};
}

// Store this token-free handle in the protected run journal before installation.
// The digest is sensitive verifier material and must not be included in logs.
export function recoveryHandle(f) {
  return {credential_id:f.credential_id,digest:f.digest,expires_at:f.expires_at};
}

const query = (db, sql, ...params) => db.prepare(sql).bind(...params);
async function state(db, f) {
  const id = f.credential_id;
  const results = await db.batch([
    query(db,'SELECT digest,revoked,expires_at FROM credentials WHERE id=?',id),
    query(db,'SELECT credential_id FROM experiment_creators WHERE credential_id=?',id),
    query(db,'SELECT experiment_id,action FROM permissions WHERE credential_id=? ORDER BY experiment_id,action',id),
    query(db,'SELECT name,action FROM model_permissions WHERE credential_id=? ORDER BY name,action',id),
    query(db,'SELECT experiment_id,name FROM experiment_creation WHERE credential_id=? ORDER BY experiment_id',id),
  ]);
  return results.map(r => r.results);
}
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
export async function verify(db, f, {experimentId} = {}) {
  const [credentials,creators,permissions,models,experiments] = await state(db,f);
  if (!same(credentials,[{digest:f.digest,revoked:0,expires_at:f.expires_at}]) || f.expires_at <= Math.floor(Date.now()/1000)) return false;
  if (!same(models,[{name:f.model_name,action:'read'},{name:f.model_name,action:'write'}])) return false;
  if (experimentId === undefined) return creators.length === 1 && permissions.length === 0 && experiments.length === 0;
  return creators.length === 0 && same(permissions,[{experiment_id:experimentId,action:'read'},{experiment_id:experimentId,action:'write'}]) && same(experiments,[{experiment_id:experimentId,name:f.experiment_name}]);
}

export async function install(db, f) {
  const id=f.credential_id;
  if (!Number.isSafeInteger(f.expires_at) || f.expires_at <= Math.floor(Date.now()/1000)) throw Error('fixture credential expired');
  try {
    await db.batch([
      query(db,'INSERT INTO credentials(id,digest,revoked,expires_at) VALUES (?,?,0,?)',id,f.digest,f.expires_at),
      query(db,'INSERT INTO experiment_creators(credential_id) VALUES (?)',id),
      query(db,'INSERT INTO model_permissions(credential_id,name,action) VALUES (?,?,?)',id,f.model_name,'read'),
      query(db,'INSERT INTO model_permissions(credential_id,name,action) VALUES (?,?,?)',id,f.model_name,'write')
    ]);
  } catch {
    // The response may be lost after commit. Never repeat an ambiguous write.
    try { if (await verify(db,f)) return; } catch {}
    throw new Error('fixture install failed or is ambiguous; inspect and revoke before retry');
  }
  if (!await verify(db,f)) throw Error('fixture install verification failed');
}

export async function scopeExperiment(db, f, experimentId) {
  if (typeof experimentId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(experimentId)) throw Error('invalid experiment id');
  // Drop creation authority even when ownership or grant verification fails.
  try { await query(db,'DELETE FROM experiment_creators WHERE credential_id=?',f.credential_id).run(); }
  catch {
    try { if (await verify(db,f,{experimentId})) return; } catch {}
    throw new Error('creator retirement is ambiguous; inspect and revoke');
  }
  if (!await verify(db,f,{experimentId})) throw Error('experiment scope verification failed; revoke fixture');
}

export async function revoke(db, f) {
  const id=f.credential_id;
  const identity = await query(db,'SELECT digest,expires_at FROM credentials WHERE id=?',id).first();
  if (!identity && await verifyRevoked(db,f)) return;
  if (!identity || identity.digest !== f.digest || identity.expires_at !== f.expires_at)
    throw Error('fixture recovery handle does not match database identity');
  try {
    await db.batch([
      query(db,'UPDATE credentials SET revoked=1 WHERE id=? AND digest=?',id,f.digest),
      query(db,'DELETE FROM experiment_creators WHERE credential_id=?',id),
      query(db,'DELETE FROM permissions WHERE credential_id=?',id),
      query(db,'DELETE FROM model_permissions WHERE credential_id=?',id)
    ]);
  } catch {
    try { if (await verifyRevoked(db,f)) return; } catch {}
    throw new Error('fixture revocation failed or is ambiguous; inspect and retry');
  }
  if (!await verifyRevoked(db,f)) throw Error('fixture revocation verification failed');
}

export async function verifyRevoked(db, f) {
  const [credentials,creators,permissions,models] = await state(db,f);
  return (credentials.length === 0 || same(credentials,[{digest:f.digest,revoked:1,expires_at:f.expires_at}])) &&
    creators.length === 0 && permissions.length === 0 && models.length === 0;
}
