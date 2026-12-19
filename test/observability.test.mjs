import { test } from 'node:test';
import assert from 'node:assert/strict';
import { observed } from '../workers/observability.mjs';
test('bounded invocation events preserve outcomes, redact errors, and tolerate sink failure', async () => {
  const save = console.info; const events = [];
  try {
    console.info = event => events.push(JSON.parse(event));
    const ok = observed('test','fetch',async () => new Response(null,{status:200}));
    const deny = observed('test','fetch',async () => new Response(null,{status:403}));
    const invalid = observed('test','fetch',async () => new Response(null,{status:400}));
    const missing = observed('test','fetch',async () => new Response(null,{status:404}));
    const queue = observed('test','queue',async () => undefined);
    const fail = observed('test','fetch',async () => { throw new Error('secret-sentinel'); });
    assert.equal((await ok()).status,200);
    assert.equal((await deny()).status,403);
    assert.equal((await invalid()).status,400);
    assert.equal((await missing()).status,404);
    await queue();
    await assert.rejects(fail(), /secret-sentinel/);
    assert.equal((await ok()).status,200);
    assert.deepEqual(events.map(e=>e.outcome),['success','denied','client_error','client_error','completed','error','success']);
    assert.equal(JSON.stringify(events).includes('secret-sentinel'),false);
    assert.ok(events.every(e=>Object.keys(e).sort().join(',')==='duration_ms,event,operation,outcome,role'));
    console.info = () => { throw new Error('sink failure'); };
    assert.equal((await ok()).status,200);
    await assert.rejects(fail(), /secret-sentinel/);
  } finally { console.info = save; }
});
