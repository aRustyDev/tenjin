// Local-only Workflow fixture with synthetic credentials and private Core.
import {WorkflowEntrypoint} from 'cloudflare:workers';
import {exportState} from '../../workers/core/export-state.mjs';
import {runExport} from '../../workers/export/local-workflow.mjs';
import {r2Objects} from '../../workers/export/r2-objects.mjs';
import {privateExportReader} from '../../workers/export/private-access.mjs';

export class ExportFixture extends WorkflowEntrypoint {
  async run(event, step) {
    const id=event.payload.jobId;
      const ledger=exportState(this.env.DB);
      const clock=()=>Math.floor(Date.now()/1000);
      const existing=await ledger.get(id);
      if (existing?.status==='ready') return {jobId:id,status:'ready'};
      const owner=event.instanceId;
      const acquired=existing?.claimOwner===owner && existing.claimExpires>clock() ? existing : await ledger.claim(id,owner,clock(),300);
      if (!acquired) throw Error('claim unavailable');
      const reader=privateExportReader(this.env.CORE,this.env.FIXTURE_BEARER);
      const injectFinal=async phase=>{
        const write=await this.env.DB.prepare('INSERT OR IGNORE INTO fixture_final_faults (job_id,phase) VALUES (?,?)').bind(id,phase).run();
        if (write.meta.changes===1) throw Error(`injected finalization failure ${phase}`);
      };
      const result=await runExport(id,{state:ledger,reader,objects:r2Objects(this.env.EXPORTS),claim:{owner,fence:acquired.fence},clock},{pageStep:(ordinal,fn)=>step.do(`export-page-${ordinal}`,{retries:{limit:2,delay:'1 second',backoff:'constant'}},fn),finalStep:fn=>step.do('finalize-export',{retries:{limit:2,delay:'1 second',backoff:'constant'}},fn),beforeReady:()=>injectFinal('before-ready'),afterReady:()=>injectFinal('after-ready'),beforeReadyCas:async()=>{
        const revoke=await this.env.DB.prepare('SELECT job_id FROM fixture_cas_revocations WHERE job_id=?').bind(id).first();
        if (revoke) await this.env.DB.prepare("DELETE FROM permissions WHERE credential_id='owner' AND experiment_id='one' AND action='export'").run();
      },afterChunkPut:async (ordinal) => {
        if (ordinal !== 1) return;
        const write=await this.env.DB.prepare('INSERT OR IGNORE INTO fixture_faults (job_id) VALUES (?)').bind(id).run();
        if (write.meta.changes === 1) {
          const revoke=await this.env.DB.prepare('SELECT job_id FROM fixture_revocations WHERE job_id=?').bind(id).first();
          if (revoke) await this.env.DB.prepare("DELETE FROM permissions WHERE credential_id='owner' AND experiment_id='one' AND action='read'").run();
          throw Error('injected lost chunk acknowledgement');
        }
      }});
      return {jobId:result.jobId,status:result.status};
  }
}

export default {
  async fetch(request,_env,ctx) {
    const id=new URL(request.url).searchParams.get('id');
    if (!id) return new Response('missing id',{status:400});
    if (request.method==='POST') {
      try { await ctx.exports.ExportFixture.create({id,params:{jobId:id}}); }
      catch { const existing=await ctx.exports.ExportFixture.get(id); await existing.status(); }
    }
    const instance=await ctx.exports.ExportFixture.get(id);
    return Response.json(await instance.status());
  },
};
