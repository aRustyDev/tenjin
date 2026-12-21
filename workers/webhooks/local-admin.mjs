import { observed } from '../observability.mjs';

// This is a local, opt-in SDK administration fixture. No caller URL
// is ever passed to fetch. Only a private synthetic receiver is bound.
const receiver = 'https://receiver.invalid/tenjin-test';
const encoder = new TextEncoder();
const invalid = () => Response.json({error_code:'INVALID_PARAMETER_VALUE',message:'Invalid webhook request'},{status:400});
const unavailable = () => Response.json({error_code:'TEMPORARILY_UNAVAILABLE',message:'Webhook fixture unavailable'},{status:503});
const samples = {
  'REGISTERED_MODEL.CREATED':{name:'example_model',tags:{example_key:'example_value'},description:'An example registered model'},
  'MODEL_VERSION.CREATED':{name:'example_model',version:'1',source:'models:/123',run_id:'abcd1234abcd5678',tags:{example_key:'example_value'},description:'An example model version'},
  'MODEL_VERSION_TAG.SET':{name:'example_model',version:'1',key:'example_key',value:'example_value'},
  'MODEL_VERSION_TAG.DELETED':{name:'example_model',version:'1',key:'example_key'},
  'MODEL_VERSION_ALIAS.CREATED':{name:'example_model',alias:'example_alias',version:'1'},
  'MODEL_VERSION_ALIAS.DELETED':{name:'example_model',alias:'example_alias'},
};
const eventKey = e => e.entity+'.'+e.action;
const validEvent = e => e && typeof e.entity === 'string' && typeof e.action === 'string' &&
  Object.keys(e).length===2 && Object.hasOwn(samples,eventKey(e));

async function boundedText(stream,limit) {
  if (!stream) return '';
  const reader = stream.getReader(), decoder = new TextDecoder();
  let bytes = 0, text = '';
  while (true) {
    const {value,done} = await reader.read();
    if (done) return text+decoder.decode();
    bytes += value.byteLength;
    if (bytes > limit) { await reader.cancel(); throw Error('oversize'); }
    text += decoder.decode(value,{stream:true});
  }
}

// The pinned Python serializer uses a space after separators. Example event
// keys and values are fixed, ASCII-only fixture data.
function wire(value) {
  if (typeof value !== 'object') return JSON.stringify(value);
  return '{'+Object.entries(value).map(([k,v]) => JSON.stringify(k)+': '+wire(v)).join(', ')+'}';
}

async function testReceiver(env,config,event,confirm) {
  if (!env.TEST_RECEIVER || !validEvent(event) ||
      (config.key_ref !== null && (config.key_ref !== 'fixture-v1' || !env.TEST_SIGNING_KEY))) return unavailable();
  const now = new Date(), id = crypto.randomUUID(), timestamp = String(Math.floor(now.getTime()/1000));
  const body = wire({entity:event.entity.toLowerCase(),action:event.action.toLowerCase(),
    timestamp:now.toISOString().replace('Z','000+00:00'),data:samples[eventKey(event)]});
  const headers = {'content-type':'application/json','x-mlflow-delivery-id':id,'x-mlflow-timestamp':timestamp};
  if (config.key_ref) {
    const key = await crypto.subtle.importKey('raw',encoder.encode(env.TEST_SIGNING_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign']);
    const mac = await crypto.subtle.sign('HMAC',key,encoder.encode(id+'.'+timestamp+'.'+body));
    headers['x-mlflow-signature'] = 'v1,'+btoa(String.fromCharCode(...new Uint8Array(mac)));
  }
  const permit = await confirm(config.revision);
  if (!permit.ok) return permit;
  let timer;
  try {
    const receive = async () => {
      const response = await env.TEST_RECEIVER.fetch(new Request(receiver,{method:'POST',body,headers,redirect:'manual'}));
      return {success:response.status<400,response_status:response.status,response_body:await boundedText(response.body,8192)};
    };
    const timeout = new Promise((_,reject) => {timer = setTimeout(() => reject(Error('timeout')),1500);});
    return Response.json({result:await Promise.race([receive(),timeout])});
  } catch {
    // Ambiguous effect. A 200 test result prevents transport retries.
    return Response.json({result:{success:false,error_message:'Webhook test outcome unknown'}});
  } finally { clearTimeout(timer); }
}

export default {
  fetch: observed('webhook','sdk_admin',async (request,env) => {
    const url = new URL(request.url);
    const match = /^\/api\/2\.0\/mlflow\/webhooks(?:\/([A-Za-z0-9_-]{1,128})(\/test)?)?$/.exec(url.pathname);
    if (!match || env.LOCAL_ONLY !== 'synthetic' || !env.HOOK_STATE) return unavailable();
    const [,id,test] = match;
    const methods = test ? {POST:'test'} : id ? {GET:'get',PATCH:'update',DELETE:'delete'} : {POST:'create',GET:'list'};
    const operation = methods[request.method];
    if (!operation || (operation !== 'list' && url.search)) return invalid();
    let body = {};
    try {
      const text = await boundedText(request.body,16384);
      if (text) body = JSON.parse(text);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return invalid();
    } catch { return invalid(); }
    if (operation === 'create' || operation === 'update') {
      const create = operation === 'create';
      if (!Object.keys(body).length || Object.keys(body).some(k => !['name','description','events','status','url','secret'].includes(k))) return invalid();
      if ((create || 'name' in body) && (typeof body.name !== 'string' || !body.name.trim() || body.name.length>256)) return invalid();
      if ((create || 'url' in body) && body.url !== receiver) return invalid();
      if ('description' in body && (typeof body.description !== 'string' || body.description.length>2048)) return invalid();
      // Free text is returned to other readers. Never echo the current
      // bearer or the local signing key through an ordinary public field.
      const sensitive = [env.TEST_SIGNING_KEY,request.headers.get('authorization')?.slice(7)].filter(Boolean);
      if ([body.name,body.description].some(value => value && sensitive.some(secret => value.includes(secret)))) return invalid();
      if ('status' in body && !['ACTIVE','DISABLED'].includes(body.status)) return invalid();
      if ((create || 'events' in body) && (!Array.isArray(body.events) || !body.events.length || body.events.length>6 ||
        !body.events.every(validEvent) || new Set(body.events.map(eventKey)).size!==body.events.length)) return invalid();
      if ('secret' in body) {
        // Local fixture accepts only its single preinstalled synthetic key.
        if (!env.TEST_SIGNING_KEY || body.secret !== env.TEST_SIGNING_KEY) return invalid();
        delete body.secret;
        body.key_ref = 'fixture-v1';
      }
    } else if (test) {
      if (Object.keys(body).some(k => k!=='event') || ('event' in body && !validEvent(body.event))) return invalid();
    } else if (Object.keys(body).length) return invalid();
    if (operation === 'list') {
      const p = url.searchParams;
      if ([...p.keys()].some(k => !['max_results','page_token'].includes(k) || p.getAll(k).length !== 1)) return invalid();
      const size = p.get('max_results') ?? '100';
      if (!/^[1-9][0-9]{0,3}$/.test(size) || Number(size)>1000) return invalid();
      body = {limit:Number(size),token:p.get('page_token')};
    }
    const command = data => env.HOOK_STATE.fetch(new Request('https://state.invalid/admin',{
      method:'POST',headers:{authorization:request.headers.get('authorization'),'content-type':'application/json'},
      body:JSON.stringify({id,...data}),
    }));
    try {
      const response = await command({operation,body});
      if (!test || !response.ok) return response;
      const config = await response.json();
      return await testReceiver(env,config,body.event ?? config.event,revision => command({operation:'confirm',revision}));
    } catch { return unavailable(); }
  }),
};
