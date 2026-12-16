// Test-only caller. This is not configured as a public endpoint.
export default {fetch(request,env){return env.CORE.fetch(request);}};
