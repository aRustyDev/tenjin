// Private Core primitives for a local T05 candidate. These functions do not
// expose HTTP routes, perform egress, or decide caller authorization.
const encoder = new TextEncoder();
function assertId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new TypeError('invalid identifier');
}
export async function deliveryId(event, subscription, revision, generation = 0) {
  assertId(event); assertId(subscription);
  if (!Number.isSafeInteger(revision) || revision < 1 || !Number.isSafeInteger(generation) || generation < 0) throw new TypeError('invalid revision');
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify([event, subscription, revision, generation])));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}
export async function admit(db, event, subscription, revision) {
  const id = await deliveryId(event, subscription, revision);
  await db.prepare(`INSERT OR IGNORE INTO hook_receipts(delivery_id,event_id,subscription_id,subscription_revision)
    SELECT ?,d.event_id,d.subscription_id,d.subscription_revision FROM webhook_deliveries d
    JOIN hook_event_snapshots s ON s.event_id=d.event_id
    WHERE d.event_id=? AND d.subscription_id=? AND d.subscription_revision=?`)
    .bind(id,event,subscription,revision).run();
  return await db.prepare('SELECT * FROM hook_receipts WHERE delivery_id=?').bind(id).first();
}
export async function claim(db, id, now, until) {
  assertId(id);
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(until) || until <= now) throw new TypeError('invalid lease');
  return await db.prepare(`UPDATE hook_receipts SET fence=fence+1, lease_until=?
    WHERE delivery_id=? AND transport_scope IS NULL AND outcome='pending' AND lease_until<=? AND EXISTS (
      SELECT 1 FROM webhook_subscriptions s WHERE s.id=subscription_id
      AND s.revision=subscription_revision AND s.enabled=1 AND s.revision=(
        SELECT max(x.revision) FROM webhook_subscriptions x WHERE x.id=s.id))
    RETURNING fence`).bind(until,id,now).first();
}
export async function settle(db, id, fence, now, outcome) {
  assertId(id);
  if (!Number.isSafeInteger(fence) || fence < 1 || !Number.isSafeInteger(now) || !['pending','success','failed'].includes(outcome)) throw new TypeError('invalid settlement');
  const row = await db.prepare(`UPDATE hook_receipts SET outcome=?,lease_until=0
    WHERE delivery_id=? AND transport_scope IS NULL AND outcome='pending' AND fence=? AND lease_until>?
    RETURNING outcome`).bind(outcome,id,fence,now).first();
  return row !== null;
}
export async function markDispatched(db, id) {
  assertId(id);
  await db.prepare('UPDATE hook_receipts SET dispatch=1 WHERE delivery_id=?').bind(id).run();
}
// Only the live claimant may record exhaustion for its own attempt. A delayed
// DLQ notification without its current fence is insufficient evidence.
export async function deadLetter(db, id, fence, now) {
  assertId(id);
  if (!Number.isSafeInteger(fence) || fence < 1 || !Number.isSafeInteger(now)) throw new TypeError('invalid dead-letter claim');
  const row = await db.prepare(`UPDATE hook_receipts SET outcome='exhausted', lease_until=0
    WHERE delivery_id=? AND transport_scope IS NULL AND outcome='pending' AND fence=? AND lease_until>? RETURNING outcome`).bind(id,fence,now).first();
  return row !== null;
}

// These private functions require a caller that has authenticated the transport
// scope and read a committed authoritative attempt receipt. A queue hint or an
// unauthenticated callback is not a settlement receipt.
export async function bindTransport(db, scope, id, event, subscription, revision, generation = 0) {
  assertId(scope); assertId(id); assertId(event); assertId(subscription);
  if (!Number.isSafeInteger(revision) || revision < 1 || !Number.isSafeInteger(generation) || generation < 0) throw new TypeError('invalid identity');
  const row = await db.prepare(`UPDATE hook_receipts SET transport_scope=?
    WHERE delivery_id=? AND event_id=? AND subscription_id=? AND subscription_revision=? AND generation=?
      AND ((transport_scope IS NULL AND outcome='pending' AND fence=0 AND lease_until=0) OR transport_scope=?) RETURNING delivery_id`)
    .bind(scope,id,event,subscription,revision,generation,scope).first();
  return row !== null;
}

export async function projectSettlement(db, scope, id, event, subscription, revision, generation, epoch, outcome) {
  assertId(scope); assertId(id); assertId(event); assertId(subscription);
  if (!Number.isSafeInteger(revision) || revision < 1 || !Number.isSafeInteger(generation) || generation < 0 ||
      !Number.isSafeInteger(epoch) || epoch < 1 || !['pending','success','failed','exhausted'].includes(outcome)) throw new TypeError('invalid transport receipt');
  const row = await db.prepare(`UPDATE hook_receipts SET outcome=?,transport_epoch=?
    WHERE transport_scope=? AND delivery_id=? AND event_id=? AND subscription_id=? AND subscription_revision=? AND generation=?
      AND ((outcome='pending' AND transport_epoch<?) OR (transport_epoch=? AND outcome=?))
    RETURNING outcome`).bind(outcome,epoch,scope,id,event,subscription,revision,generation,epoch,epoch,outcome).first();
  return row !== null;
}

// Fixture primitive only. The private caller MUST authenticate the transport
// and verify its current committed send-start and lease for this exact epoch.
// This INSERT serializes with subscription changes in the same D1 database.
// A successful insert is the policy linearization point; later disable leaves
// the already permitted attempt in flight. A duplicate is never reissued.
export async function permitTransportStart(db, scope, id, event, subscription, revision, generation, epoch) {
  assertId(scope); assertId(id); assertId(event); assertId(subscription);
  if (!Number.isSafeInteger(revision) || revision < 1 || !Number.isSafeInteger(generation) || generation < 0 || !Number.isSafeInteger(epoch) || epoch < 1) throw new TypeError('invalid permit identity');
  const row = await db.prepare(`INSERT INTO hook_send_permits(delivery_id,epoch,scope,event_id,subscription_id,revision,generation)
    SELECT r.delivery_id,?,r.transport_scope,r.event_id,r.subscription_id,r.subscription_revision,r.generation
    FROM hook_receipts r JOIN webhook_subscriptions s ON s.id=r.subscription_id AND s.revision=r.subscription_revision
    WHERE r.delivery_id=? AND r.transport_scope=? AND r.event_id=? AND r.subscription_id=?
      AND r.subscription_revision=? AND r.generation=? AND r.outcome='pending' AND r.transport_epoch<?
      AND s.enabled=1 AND s.revision=(SELECT max(x.revision) FROM webhook_subscriptions x WHERE x.id=s.id)
      AND NOT EXISTS (SELECT 1 FROM hook_send_permits p WHERE p.delivery_id=r.delivery_id AND p.epoch>=?)
    ON CONFLICT DO NOTHING RETURNING delivery_id`).bind(epoch,id,scope,event,subscription,revision,generation,epoch,epoch).first();
  return row !== null;
}
