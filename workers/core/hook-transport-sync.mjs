// Local private-service integration. The caller supplies a trusted service
// binding and its scoped credential; a queue hint never constitutes a receipt.
import {projectSettlement} from './hook-state.mjs';
const idPattern=/^[A-Za-z0-9_-]{1,128}$/;
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
export async function syncTransportReceipt(db, transport, scope, token, id) {
  if (!idPattern.test(scope ?? '') || !idPattern.test(id ?? '') || !tokenPattern.test(token ?? '') || typeof transport?.fetch !== 'function') throw new TypeError('invalid transport configuration');
  const local=await db.prepare('SELECT * FROM hook_receipts WHERE delivery_id=? AND transport_scope=?').bind(id,scope).first();
  if (!local) return false;
  let response;
  try { response=await transport.fetch(new Request('https://producer.example.invalid/internal/mlflow/receipt?id='+encodeURIComponent(id),{
    headers:{authorization:'Bearer '+token},redirect:'error'})); } catch { return false; }
  if (!response.ok) return false;
  let receipt;
  try {receipt=await response.json();} catch {return false;}
  if (receipt?.scope!==scope || receipt.id!==id || receipt.subscriber!==local.subscription_id || receipt.revision!==local.subscription_revision ||
      !Number.isSafeInteger(receipt.epoch) || receipt.epoch<1 || !['pending','success','failed','exhausted'].includes(receipt.outcome)) return false;
  return projectSettlement(db,scope,id,local.event_id,local.subscription_id,local.subscription_revision,local.generation,receipt.epoch,receipt.outcome);
}

// Fixture-only: the replay authority is separate from the admission token.
// Retries resume after any acknowledged prepare or durable authorization.
export async function replayTransport(db,transport,scope,token,replayToken,activationToken,originalId,command) {
  if (![scope,originalId,command].every(v=>idPattern.test(v??'')) || ![token,replayToken,activationToken].every(v=>tokenPattern.test(v??'')) || typeof transport?.fetch!=='function') throw new TypeError('invalid replay configuration');
  const original=await db.prepare('SELECT * FROM hook_receipts WHERE delivery_id=? AND transport_scope=?').bind(originalId,scope).first();
  if (!original) return null;
  const headers={authorization:'Bearer '+token,'x-mlflow-replay-authorization':'Bearer '+replayToken,'content-type':'application/json'};
  const post=async (path,body,extra={})=>{try {return await transport.fetch(new Request('https://producer.example.invalid/internal/mlflow/'+path,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(body),redirect:'error'}));} catch {return null;}};
  const prepared=await post('replay-prepare',{id:originalId,command});
  if (!prepared?.ok) return null;
  let remote; try {remote=await prepared.json();} catch {return null;}
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([scope,originalId,command]))));
  const id=Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('');
  const generation=parseInt(id.slice(0,12),16)+1;
  if (remote?.id!==id || remote.scope!==scope || remote.subscriber!==original.subscription_id || !Number.isSafeInteger(remote.revision)) return null;
  await db.prepare(`INSERT OR IGNORE INTO hook_replay_authorizations(delivery_id,original_id,scope,command,event_id,subscription_id,revision,generation)
    SELECT ?,?,?,?,?,s.id,s.revision,? FROM webhook_subscriptions s WHERE s.id=? AND s.revision=? AND s.enabled=1
    AND s.revision=(SELECT max(x.revision) FROM webhook_subscriptions x WHERE x.id=s.id)`)
    .bind(id,originalId,scope,command,original.event_id,generation,original.subscription_id,remote.revision).run();
  const auth=await db.prepare(`SELECT a.* FROM hook_replay_authorizations a JOIN webhook_subscriptions s ON s.id=a.subscription_id AND s.revision=a.revision
    WHERE a.delivery_id=? AND a.original_id=? AND a.scope=? AND a.command=? AND s.enabled=1 AND s.revision=(SELECT max(x.revision) FROM webhook_subscriptions x WHERE x.id=s.id)`)
    .bind(id,originalId,scope,command).first();
  if (!auth || auth.event_id!==original.event_id || auth.subscription_id!==original.subscription_id || auth.revision!==remote.revision || auth.generation!==generation) return null;
  const activated=await post('replay-activate',{id:originalId,command},{'x-mlflow-activation-authorization':'Bearer '+activationToken});
  return activated?.ok ? id : null;
}
