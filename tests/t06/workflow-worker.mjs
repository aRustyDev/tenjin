// Local-only Workflow fixture with synthetic credentials and private Core.
import {WorkflowEntrypoint} from 'cloudflare:workers';
import {exportState} from '../../workers/core/export-state.mjs';
import {tokenDigest} from '../../workers/core/export-access.mjs';
import {runExport} from '../../workers/export/local-workflow.mjs';
import {r2Objects} from '../../workers/export/r2-objects.mjs';
import {scheduledRecovery} from '../../workers/export/scheduled-recovery.mjs';
import {privateExportReader} from '../../workers/export/private-access.mjs';
import {recoveryDiagnostics} from '../../workers/export/recovery-diagnostics.mjs';
import {claimScheduled} from '../../workers/core/export-claims.mjs';
import {reconcileExport,controlExport} from '../../workers/export/recovery-orchestrator.mjs';

// Synchronize the external PATCH with a real replacement, without sleeping
// until an assumed stage or editing the lease from the test runner.
async function pauseBarrier(env,id,phase) {
  if (env.PAUSE_AT!==phase) return;
  await env.DB.prepare('INSERT INTO fixture_barrier VALUES (?,?)').bind(id,phase).run();
  const controls=recoveryDiagnostics(env.DB);
  for (let i=0;i<250;i++) {
    if ((await controls.get(id))?.desired==='paused') return;
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  throw Error('pause barrier timed out');
}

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
      const replacement=owner!==id && this.env.RECOVER_EXPIRED==='yes';
      const injectPause=replacement && event.payload.expected?.version===0;
      const failReplacement=replacement && event.payload.expected?.fence<=Number(this.env.FAIL_REPLACEMENTS);
      const ttl=failReplacement ? 4 : this.env.RECOVER_EXPIRED==='yes' && existing?.status==='pending' ? (this.env.WATCH ? 13 : 7) : 300;
      if (injectPause) await pauseBarrier(this.env,id,'before-claim');
      const acquired=existing?.claimOwner===owner && existing.claimExpires>clock()
        ? existing
        : this.env.RECOVER_EXPIRED==='yes'
          ? await claimScheduled(this.env.DB,id,owner,clock(),ttl,event.payload.expected)
          : await ledger.claim(id,owner,clock(),ttl);
      if (!acquired) throw Error('claim unavailable');
      if (injectPause) await pauseBarrier(this.env,id,'after-claim');
      if (failReplacement) throw Error('fixture replacement failed after acquiring claim');
      const reader=privateExportReader(this.env.CORE,this.env.FIXTURE_BEARER);
      const injectFinal=async phase=>{
        const write=await this.env.DB.prepare('INSERT OR IGNORE INTO fixture_final_faults (job_id,phase) VALUES (?,?)').bind(id,phase).run();
        if (write.meta.changes===1) throw Error(`injected finalization failure ${phase}`);
      };
      const result=await runExport(id,{state:ledger,reader,objects:r2Objects(this.env.EXPORTS),claim:{owner,fence:acquired.fence},clock},{pageStep:(ordinal,fn)=>step.do(`export-page-${ordinal}`,{retries:{limit:2,delay:this.env.RETRY_DELAY || '1 second',backoff:'constant'}},fn),finalStep:fn=>step.do('finalize-export',{retries:{limit:2,delay:'1 second',backoff:'constant'}},fn),beforeReady:()=>injectFinal('before-ready'),afterReady:()=>injectFinal('after-ready'),beforeReadyCas:async()=>{
        if (injectPause) await pauseBarrier(this.env,id,'before-ready');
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
        await reconcileExport({id,state:exportState(env.DB),controls:recoveryDiagnostics(env.DB),workflows:ctx.exports.ExportFixture,now:Math.floor(Date.now()/1000)});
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
      const params={jobId:id};
      if (_env.RECOVER_EXPIRED==='yes') {
        const controls=recoveryDiagnostics(_env.DB);
        await controls.create(id);
        const control=await controls.get(id);
        if (control.desired!=='running') return new Response('paused',{status:409});
        params.expected={owner:null,fence:0,version:control.version};
      }
      try { await ctx.exports.ExportFixture.create({id,params}); }
      catch { const existing=await ctx.exports.ExportFixture.get(id); await existing.status(); }
    }
    const instance=await ctx.exports.ExportFixture.get(id);
    if (request.method==='PATCH') {
      if (_env.RECOVER_EXPIRED==='yes') {
        return controlExport({request,id,controls:recoveryDiagnostics(_env.DB),digest:await tokenDigest(request.headers.get('authorization')),now:Math.floor(Date.now()/1000)});
      }
      await instance.pause();
      await instance.resume();
    }
    return Response.json(await instance.status());
  },
};
