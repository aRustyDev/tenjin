// Opt-in, loopback-only composition. The alarm carries a job reference and
// wakes the existing reconciler. Only the Core claim CAS can change ownership.
import {DurableObject} from 'cloudflare:workers';
import fixture from './workflow-worker.mjs';
import {exportState} from '../../workers/core/export-state.mjs';
import {recoveryDiagnostics} from '../../workers/export/recovery-diagnostics.mjs';
import {reconcileExport} from '../../workers/export/recovery-orchestrator.mjs';
import {exportAuthority} from '../../workers/core/export-authority.mjs';
export {ExportFixture} from './workflow-worker.mjs';

export class ExportWatchdog extends DurableObject {
  async arm(id, due) {
    if (this.ctx.id.name !== id || !Number.isSafeInteger(due)) throw Error('invalid watch');
    // Concurrent starts must never postpone the original deadline.
    await this.ctx.blockConcurrencyWhile(async () => {
      const old = await this.ctx.storage.getAlarm();
      if (old === null || due < old) await this.ctx.storage.setAlarm(due);
    });
  }

  async alarm(info) {
    const id = this.ctx.id.name;
    const db = this.env.DB;
    const state = exportState(db);
    const controls = recoveryDiagnostics(db);
    const job = await state.get(id);
    const now = Math.floor(Date.now()/1000);
    // A delayed first claim may have pushed expiry past the initial alarm.
    if (job?.status === 'running' && job.claimExpires > now) {
      await this.arm(id,job.claimExpires*1000);
      return;
    }
    const authorized = await db.prepare(`SELECT 1 FROM export_jobs j JOIN credentials c
      ON c.id=j.principal WHERE j.id=? AND ${exportAuthority}`).bind(id,now).first();
    if (job?.status==='ready') return;
    const result = authorized ? await reconcileExport({
      id, state, controls, workflows:this.ctx.exports.ExportFixture, now,
    }) : 'denied';
    await db.prepare('INSERT INTO fixture_alarm VALUES (?,?,?,?)')
      .bind(id,info.scheduledTime,Date.now(),result).run();
  }
}

export default {
  async fetch(request, env, ctx) {
    if (request.headers.get('authorization') !== env.FIXTURE_BEARER) return new Response(null,{status:404});
    if (request.method === 'POST') {
      const id = new URL(request.url).searchParams.get('id');
      if (!id || !await exportState(env.DB).get(id)) return new Response(null,{status:404});
      await env.WATCH.getByName(id).arm(id, Date.now()+14000);
    }
    return fixture.fetch(request,env,ctx);
  },
};
