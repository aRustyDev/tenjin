import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {exportState} from '../../workers/core/export-state.mjs';
import {r2Objects} from '../../workers/export/r2-objects.mjs';
import {privateExportReader} from '../../workers/export/private-access.mjs';
import {streamExport} from '../../workers/export/local-workflow.mjs';

export async function checkWatchdog({mf,db,original,first,intent,mode,bearer,readyAt,firstRead}) {
  const id=original.id;
  const state=exportState(db);
  const events=(await db.prepare('SELECT due, finished, result FROM fixture_alarm WHERE job_id=?').bind(id).all()).results;
  assert.equal(events.length,1,'expected one autonomous alarm');
  const [{due,finished,result}]=events;
  assert.ok(readyAt < due && due >= original.claimExpires*1000 && due <= finished && finished < firstRead);
  const final=await state.get(id);
  const transition=(await db.prepare('SELECT at FROM fixture_publication WHERE job_id=?').bind(id).all()).results;
  const reader=privateExportReader(await mf.getWorker('core'),bearer);
  const objects=r2Objects(await mf.getR2Bucket('EXPORTS','t06-workflow'));
  const read=()=>streamExport(id,bearer,{state,reader,objects});
  assert.deepEqual(await state.getChunk(id,0),first);
  const blocked=mode==='paused' || mode==='revoked';
  if (blocked) {
    assert.equal(result,mode==='paused' ? 'paused-or-missing' : 'denied');
    assert.equal(transition.length,0);
    assert.equal(final.status,'running');
    assert.equal(final.manifest,null);
    assert.equal(await state.getChunk(id,1),null);
    assert.equal(await state.getIntent(id,1),intent);
    await assert.rejects(read(),/export unavailable/);
  } else {
    assert.equal(result,'replacement');
    assert.equal(final.status,'ready');
    assert.equal(final.fence,original.fence+1);
    assert.equal(transition.length,1);
    assert.ok(transition[0].at>=due && transition[0].at<firstRead,'read-assisted publication');
    await assert.rejects(state.assertClaim(id,original.claimOwner,original.fence,Math.floor(firstRead/1000)),/claim lost/);
    const second=await state.getChunk(id,1);
    assert.equal(second.fence,original.fence);
    assert.equal(second.count,1);
    assert.equal(second.digest,createHash('sha256').update(intent).digest('hex'));
    assert.equal(await state.getIntent(id,1),null);
    assert.deepEqual(await new Response(await read()).json(),
      Array.from({length:101},(_,i)=>({id:'allowed-'+(i+1)})));
    await db.prepare("DELETE FROM permissions WHERE credential_id='owner' AND action='export'").run();
    await assert.rejects(read(),/denied/);
  }
  console.log(JSON.stringify({event:'t06.local.watchdog',mode,result,readyAt,due,finished,firstRead,
    publishedAt:transition[0]?.at??null,readyTransitions:transition.length,
    verifiedRows:blocked?0:101,originalFence:original.fence,finalFence:final.fence}));
}
