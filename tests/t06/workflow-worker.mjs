// Local-only Workflow fixture with synthetic credentials and private Core.
import {WorkflowEntrypoint} from 'cloudflare:workers';
import {exportState} from '../../workers/core/export-state.mjs';
import {runExport} from '../../workers/export/local-workflow.mjs';
import {r2Objects} from '../../workers/export/r2-objects.mjs';
import {scheduledRecovery} from '../../workers/export/scheduled-recovery.mjs';
import {privateExportReader} from '../../workers/export/private-access.mjs';

export class ExportFixture extends WorkflowEntrypoint {
  async run(event, step) {
    const id=event.payload.jobId;
      if (this.env.FAIL_ONCE === 'yes') {
        const fault=await this.env.DB.prepare('DELETE FROM fixture_terminal_fault WHERE job_id=?').bind(id).run();
        if (fault.meta.changes===1) throw Error('fixture terminal failure');
      }
      const ledger=exportState(this.env.DB);
      const clock=()=>Math.floor(Date.now()/1000);
      const existing=await ledger.get(id);
      if (existing?.status==='ready') return {jobId:id,status:'ready'};
      const owner=event.instanceId;
      // The repair fixtures shorten leases only for injected failures. The
      // original restart and takeover controls retain their 300 second lease.
      const failReplacement=this.env.FAIL_REPLACEMENT==='yes' && existing?.fence===1 &&
        owner===id+'-recovery-1';
      const ttl=this.env.RECOVER_EXPIRED==='yes' && (existing?.status==='pending' || failReplacement) ? 7 : 300;
      const acquired=existing?.claimOwner===owner && existing.claimExpires>clock() ? existing : await ledger.claim(id,owner,clock(),ttl);
      if (!acquired) throw Error('claim unavailable');
      if (failReplacement) throw Error('fixture replacement failed after acquiring claim');
      const reader=privateExportReader(this.env.CORE,this.env.FIXTURE_BEARER);
      const injectFinal=async phase=>{
        const write=await this.env.DB.prepare('INSERT OR IGNORE INTO fixture_final_faults (job_id,phase) VALUES (?,?)').bind(id,phase).run();
        if (write.meta.changes===1) throw Error(`injected finalization failure ${phase}`);
      };
      const result=await runExport(id,{state:ledger,reader,objects:r2Objects(this.env.EXPORTS),claim:{owner,fence:acquired.fence},clock},{pageStep:(ordinal,fn)=>step.do(`export-page-${ordinal}`,{retries:{limit:2,delay:this.env.RETRY_DELAY || '1 second',backoff:'constant'}},fn),finalStep:fn=>step.do('finalize-export',{retries:{limit:2,delay:'1 second',backoff:'constant'}},fn),beforeReady:()=>injectFinal('before-ready'),afterReady:()=>injectFinal('after-ready'),beforeReadyCas:async()=>{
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
  async scheduled(event, env, ctx) {
    if (event.cron !== '* * * * *' || !Number.isSafeInteger(event.scheduledTime)) throw Error('unexpected scheduled event');
    await scheduledRecovery({state:exportState(env.DB),principal:'owner',now:Math.floor(event.scheduledTime/1000),limit:10,start:async id=>{
      if (env.RECOVER_EXPIRED==='yes') {
        // A stalled instance may still report running. Only a new Workflow
        // for the exact expired fence can attempt a replacement. The ledger
        // claim remains authoritative if the original wakes up concurrently.
        const job=await exportState(env.DB).get(id);
        if (job?.status!=='running' || !Number.isSafeInteger(job.claimExpires) ||
            job.claimExpires>Math.floor(Date.now()/1000)) return;
        // Only the double-failure fixture may replace its failed first repair.
        // Keep the original Workflow's pause check on every tick.
        if (job.claimOwner!==id) {
          if (env.FAIL_REPLACEMENT!=='yes' || job.fence!==2 || job.claimOwner!==id+'-recovery-1') return;
          const previous=await ctx.exports.ExportFixture.get(job.claimOwner);
          if ((await previous.status()).status!=='errored') return;
        }
        const original=await ctx.exports.ExportFixture.get(id);
        if ((await original.status()).status!=='running') return;
        const replacement=id+'-recovery-'+job.fence;
        await ctx.exports.ExportFixture.create({id:replacement,params:{jobId:id}});
        return;
      }
      try { await ctx.exports.ExportFixture.create({id,params:{jobId:id}}); }
      catch {
        const instance=await ctx.exports.ExportFixture.get(id);
        const status=await instance.status();
        if (status.status==='errored' || status.status==='terminated') await instance.restart();
      }
    }});
  },
  async fetch(request,_env,ctx) {
    const id=new URL(request.url).searchParams.get('id');
    if (!id) return new Response('missing id',{status:400});
    if (request.method==='POST') {
      try { await ctx.exports.ExportFixture.create({id,params:{jobId:id}}); }
      catch { const existing=await ctx.exports.ExportFixture.get(id); await existing.status(); }
    }
    const instance=await ctx.exports.ExportFixture.get(id);
    if (request.method==='PATCH') {
      await instance.pause();
      if (_env.RECOVER_EXPIRED!=='yes') await instance.resume();
    }
    return Response.json(await instance.status());
  },
};
