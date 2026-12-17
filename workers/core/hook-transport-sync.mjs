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
