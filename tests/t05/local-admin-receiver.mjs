// Private synthetic Worker. Store only the minimal receiver evidence so
// the controller can independently verify exact signatures and counts.
export default {
  async fetch(request,env) {
    if (request.url !== 'https://receiver.invalid/tenjin-test' || request.method !== 'POST' ||
        request.headers.has('authorization') || request.headers.has('cookie')) return new Response('bad boundary',{status:400});
    const body = await request.text();
    const h = name => request.headers.get('x-mlflow-'+name);
    await env.DB.prepare('INSERT INTO local_test_effects VALUES(?,?,?,?)')
      .bind(h('delivery-id'),h('timestamp'),h('signature'),body).run();
    if (JSON.parse(body).action === 'deleted') return new Response('busy',{status:503});
    return new Response(h('signature') ? 'signed' : 'unsigned');
  },
};
