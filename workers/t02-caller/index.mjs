// Local Wrangler entrypoint for an isolated remote service-binding witness.
// Run it only on a loopback listener with a dedicated temporary credential.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
        !url.pathname.startsWith('/api/2.0/mlflow/') || !env.GATEWAY) {
      return new Response('unavailable', {status: 404});
    }
    return env.GATEWAY.fetch(request);
  }
};
