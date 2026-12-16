import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import ui from '../../workers/ui/local-search.mjs';

const browser=process.env.CHROME || '/Applications/Google Chrome Dev.app/Contents/MacOS/Google Chrome Dev';
const profile=await mkdtemp(join(tmpdir(),'tenjin-t03-browser-'));
const env={AUTH:{async fetch(){return new Response(null,{headers:{authorization:'Bearer synthetic-browser-token'}});}},
  CORE:{async fetch(){return Response.json({runs:[{run_name:'visible'}],total:1,suggestions:['<img src=x onerror=alert(1)>']});}}};
const server=createServer(async(req,res)=>{
  const response=await ui.fetch(new Request('http://127.0.0.1:'+server.address().port+req.url),env);
  res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
});
try {
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const child=spawn(browser,['--headless','--disable-gpu','--no-sandbox','--disable-background-networking',`--user-data-dir=${profile}`,'--dump-dom',`http://127.0.0.1:${server.address().port}/runs`]);
  let output='',errors='';child.stdout.on('data',x=>output+=x);child.stderr.on('data',x=>errors+=x);
  const status=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',resolve);});
  assert.equal(status,0,errors.slice(-1000));
  assert.match(output,/data-hydrated="true"/);
  assert.match(output,/<span id="run-count">1<\/span>/);
  assert.match(output,/&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(output,/<img src="x"/);
  console.log('PASS browser hydration and escaped scoped suggestions');
} finally {
  await new Promise(resolve=>server.close(resolve));
  await rm(profile,{recursive:true,force:true});
}
