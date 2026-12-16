import {exportAccess} from '../../workers/core/export-access.mjs';
export default {fetch(request,env){return exportAccess(env.DB,()=>Math.floor(Date.now()/1000)).fetch(request);}};
