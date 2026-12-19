import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');
const file = path => ({ type: 'esm', contents: readFileSync(`${root}/${path}`, 'utf8') });
const paths = ['workers/core/index.mjs','workers/observability.mjs', 'workers/core/tracking.mjs', 'workers/core/registry.mjs', 'workers/core/artifacts.mjs', 'workers/artifacts/grant.mjs'];

export function validateTarget(target, receipt) {
  const keys = ['account_id', 'database_name', 'database_id', 'webhooks_enabled', 'r2_enabled'];
  if (!target || Object.keys(target).sort().join() !== keys.sort().join() ||
      !/^[0-9a-f]{32}$/.test(target.account_id) ||
      !/^tenjin-t02-qual-[a-z0-9-]{6,40}$/.test(target.database_name) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(target.database_id) ||
      target.webhooks_enabled !== false || target.r2_enabled !== false) throw Error('invalid isolated target');
  if (!receipt || receipt.uuid !== target.database_id || receipt.name !== target.database_name) throw Error('D1 identity mismatch');
}

// Verify the account-scoped API result before any remote proxy starts.
export async function identity(target, token, fetcher = fetch) {
  if (!token) throw Error('Cloudflare token required');
  validateTarget(target, {uuid: target.database_id, name: target.database_name});
  const url = `https://api.cloudflare.com/client/v4/accounts/${target.account_id}/d1/database/${target.database_id}`;
  const res = await fetcher(url, {headers: {authorization: `Bearer ${token}`}});
  if (!res.ok) throw Error('D1 account identity request failed');
  const json = await res.json();
  if (!json.success) throw Error('D1 account identity request failed');
  validateTarget(target, json.result);
  return json.result;
}

export async function startBinding({ mode, target, configPath, token, sessionFactory, miniflareModule, fetcher, cursorKey }) {
  if (mode !== 'local' && mode !== 'remote') throw Error('explicit local or remote mode required');
  if (mode !== 'local' && cursorKey !== undefined) throw Error('cursor fixture key is local only');
  let session;
  let mf;
  try {
    if (mode === 'remote') {
      await identity(target, token, fetcher);
      if (!configPath) throw Error('remote runner config required');
      const config = JSON.parse(readFileSync(configPath));
      const bindings = config.d1_databases;
      if (Object.keys(config).sort().join() !== ['account_id','compatibility_date','d1_databases','main','name'].sort().join() ||
          config.name !== 'tenjin-t02-core-local' || config.main !== `${root}/workers/core/index.mjs` ||
          config.account_id !== target.account_id || !Array.isArray(bindings) || bindings.length !== 1 ||
          bindings[0].binding !== 'DB' || bindings[0].database_id !== target.database_id ||
          bindings[0].database_name !== target.database_name || bindings[0].remote !== true ||
          config.services || config.r2_buckets || config.queues) throw Error('unsafe remote runner configuration');
      const getSession = sessionFactory || (await import(process.env.WRANGLER_MODULE || 'wrangler')).maybeStartOrUpdateRemoteProxySession;
      const proxy = await getSession({path: configPath}, null, async () => ({accountId:target.account_id, apiToken:{apiToken:token}}));
      session = proxy?.session;
      if (!session?.remoteProxyConnectionString || !session?.dispose) throw Error('remote D1 proxy unavailable');
      await session.ready;
    }
    const {Miniflare} = await import(miniflareModule || (process.env.MINIFLARE_MODULE ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare'));
    const db = {type: 'd1', id: mode === 'remote' ? target.database_id : 't02-local'};
    if (session) db.dev = {remote: true};
    const dev = session ? {remoteProxyConnectionString: session.remoteProxyConnectionString} : undefined;
    mf = new Miniflare({workers: [
      {config:{name:'gateway', compatibilityDate:'2026-12-06', manifest:{mainModule:'workers/gateway/index.mjs', modules:{'workers/observability.mjs':file('workers/observability.mjs'),'workers/gateway/index.mjs':file('workers/gateway/index.mjs')}}, env:{CORE:{type:'worker',worker:'fault'}}}},
      {config:{name:'fault', compatibilityDate:'2026-12-06', manifest:{mainModule:'fault.mjs',modules:{'fault.mjs':{type:'esm',contents:`export default {async fetch(request,env){const body=request.method==='POST'?await request.clone().json().catch(()=>({})):{}; if(typeof body.source==='string' && body.source.endsWith('/lost')) await env.DB.prepare('UPDATE t02_fault_attempts SET n=n+1').run(); const result=await env.CORE.fetch(request); if(typeof body.source==='string' && body.source.endsWith('/lost') && result.ok) throw Error('injected lost response after commit'); return result;}}`}}}, env:{CORE:{type:'worker',worker:'core'},DB:db}}, dev},
      {config:{name:'core', compatibilityDate:'2026-12-06', manifest:{mainModule:'workers/core/index.mjs', modules:Object.fromEntries(paths.map(p=>[p,file(p)]))},env:{DB:db,...(cursorKey ? {SEARCH_CURSOR_KEY:{type:'text',value:cursorKey}} : {})}}, dev},
    ]});
    const binding = await mf.getD1Database('DB', 'core');
    const gateway = await mf.getWorker('gateway');
    const core = await mf.getWorker('core');
    return {db:binding, gateway, core, url:(await mf.ready).toString(), async dispose(){try {await mf.dispose();} finally {if(session) await session.dispose();}}};
  } catch (error) {
    try {if(mf) await mf.dispose();} finally {if(session?.dispose) await session.dispose();}
    throw error;
  }
}

// A lost DDL response can leave fixture objects behind. Never claim cleanup until readback.
export async function assertFaultFixturesAbsent(db) {
  const rows=(await db.prepare("SELECT name FROM sqlite_master WHERE name IN ('t02_fault_attempts','t02_witness_fail')").all()).results;
  if(rows.length) throw Error('fault fixture cleanup unresolved; inspect and destroy the dedicated database');
}
