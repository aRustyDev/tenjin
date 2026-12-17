import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import ui from '../../workers/ui/local-search.mjs';
import {startChrome} from './chrome.mjs';

const profile=await mkdtemp(join(tmpdir(),'tenjin-t03-browser-'));
const env={AUTH:{async fetch(){return new Response(null,{headers:{authorization:'Bearer synthetic-browser-token'}});}},
  CORE:{async fetch(){return Response.json({runs:[{run_name:'visible'}],total:1,suggestions:['<img src=x onerror=alert(1)>']});}}};
const server=createServer(async(req,res)=>{
  const response=await ui.fetch(new Request('http://127.0.0.1:'+server.address().port+req.url),env);
  res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
});
let chrome;
try {
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  chrome=startChrome(['--headless','--disable-gpu','--no-sandbox','--disable-background-networking',`--user-data-dir=${profile}`,'--dump-dom',`http://127.0.0.1:${server.address().port}/runs`]);
  let output='',errors='';chrome.child.stdout.on('data',x=>output+=x);chrome.child.stderr.on('data',x=>errors+=x);
  let timer;
  const result=await Promise.race([chrome.closed,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Chrome DOM dump timed out')),10000);})]).finally(()=>clearTimeout(timer));
  if(chrome.error) throw chrome.error;
  const status=result.code;
  assert.equal(status,0,errors.slice(-1000));
  assert.match(output,/data-hydrated="true"/);
  assert.match(output,/<span id="run-count">1<\/span>/);
  assert.match(output,/&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(output,/<img src="x"/);
  console.log('PASS browser hydration and escaped scoped suggestions');
} finally {
  try { if(chrome) await chrome.stop(); } finally {
    await new Promise(resolve=>server.close(resolve));
    await rm(profile,{recursive:true,force:true});
  }
}
