// This local binding has no Gateway route. Authorize only the registered model
// fixture profile, with an immutable snapshot and no replay generation.
import {createHash, timingSafeEqual} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {observed} from '../observability.mjs';
import {transportPermitService} from './hook-transport-permit.mjs';

const tokenPattern=/^[A-Za-z0-9_-]{43}$/;

async function verifyStart(env, scope, id, epoch, receipt) {
  const snapshot=await env.DB.prepare(
    'SELECT event_type,payload,occurred_at FROM hook_event_snapshots WHERE event_id=?'
  ).bind(receipt.event_id).first();
  if (snapshot?.event_type!=='registered_model.created') return false;
  const data=JSON.parse(snapshot.payload);
  if (typeof data?.name!=='string' || Object.keys(data).length!==1) return false;
  const timestamp=Math.floor(Date.parse(snapshot.occurred_at)/1000);
  if (!Number.isSafeInteger(timestamp) || timestamp<=0) return false;
  const wire=JSON.stringify({entity:'registered_model',action:'created',timestamp:snapshot.occurred_at,
    data:{name:data.name,tags:{},description:''}});
  const response=await env.TRANSPORT_START.fetch('https://mlflow-start.example.invalid/check',{
    method:'POST',redirect:'manual',signal:AbortSignal.timeout(3000),
    headers:{'content-type':'application/json',authorization:'Bearer '+env.TRANSPORT_START_TOKEN},
    body:JSON.stringify({scope,id,epoch,subscriber:receipt.subscription_id,
      revision:receipt.subscription_revision,timestamp,bodySha256:createHash('sha256').update(wire).digest('hex')}),
  });
  await response.body?.cancel();
  if (response.status>=500) throw Error('start verification unavailable');
  return response.status===204;
}

export default {
  fetch:observed('core','transport_permit',async (request,env)=>{
    if (env.MLFLOW_LOCAL_FIXTURE!=='1') return new Response(null,{status:404});
    if (!env.DB || !env.TRANSPORT_START || !env.MLFLOW_SCOPE ||
        !tokenPattern.test(env.TENJIN_PERMIT_TOKEN ?? '') || !tokenPattern.test(env.TRANSPORT_START_TOKEN ?? '') ||
        timingSafeEqual(Buffer.from(env.TENJIN_PERMIT_TOKEN),Buffer.from(env.TRANSPORT_START_TOKEN))) {
      return new Response(null,{status:503});
    }
    try {
      return await transportPermitService(env.DB,env.MLFLOW_SCOPE,env.TENJIN_PERMIT_TOKEN,
        (...args)=>verifyStart(env,...args)).fetch(request);
    } catch { return new Response(null,{status:503}); }
  }),
};
