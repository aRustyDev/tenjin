import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {readFile,rm,mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

export function devtoolsSession(ws) {
  let next=0, failure;
  const pending=new Map(), events=[];
  const fail=()=>{
    failure ||= new Error('Chrome DevTools connection closed');
    for(const promise of pending.values()) promise.reject(failure);
    pending.clear();
  };
  ws.addEventListener('close',fail);
  ws.addEventListener('error',fail);
  ws.addEventListener('message',event=>{
    const msg=JSON.parse(event.data);
    if(msg.id) {
      const promise=pending.get(msg.id);
      if(!promise) return;
      pending.delete(msg.id);
      if(msg.error) promise.reject(Error(msg.error.message)); else promise.resolve(msg.result);
    } else events.push(msg);
  });
  const command=(method,params={},sessionId)=>new Promise((resolve,reject)=>{
    if(failure || ws.readyState !== WebSocket.OPEN) return reject(failure || new Error('Chrome DevTools connection is not open'));
    const id=++next;
    pending.set(id,{resolve,reject});
    try { ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})})); }
    catch(error) { pending.delete(id); reject(error); }
  });
  return {command,events};
}

// Chrome can publish the file before the endpoint line is complete.
export async function waitForDevTools(read, checkProcess, pause, attempts=300) {
  for (let attempt=0; attempt<attempts; attempt++) {
    checkProcess();
    let lines;
    try { lines=await read(); }
    catch (error) { if(error.code!=='ENOENT') throw error; }
    const match=/^(\d{1,5})\r?\n(\/devtools\/browser\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\s*$/i.exec(lines ?? '');
    if(match && Number(match[1])>0 && Number(match[1])<=65535)
      return {port:Number(match[1]),browserPath:match[2]};
    await pause(100);
  }
  checkProcess();
  throw Error('Chrome DevTools endpoint did not become ready before the startup deadline');
}

export async function browserDownload(base, expected) {
  const profile=await mkdtemp(join(tmpdir(),'tenjin-joined-browser-'));
  let child,ws,childClosed,spawnError;
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  try {
  const browser=process.env.CHROME || '/Applications/Google Chrome Dev.app/Contents/MacOS/Google Chrome Dev';
  child=spawn(browser,['--headless','--disable-gpu','--no-sandbox','--disable-background-networking','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{stdio:'ignore'});
  child.on('error', error => { spawnError=error; });
  childClosed=new Promise(resolve=>child.once('close',resolve));
  const active=join(profile,'DevToolsActivePort');
  const {port,browserPath}=await waitForDevTools(()=>readFile(active,'utf8'),()=>{
    if(spawnError) throw spawnError;
    if(child.exitCode !== null || child.signalCode !== null) throw new Error('Chrome exited before opening DevTools');
  },sleep);
  ws=new WebSocket(`ws://127.0.0.1:${port}${browserPath}`);await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
  const {command,events}=devtoolsSession(ws);
  await command('Browser.setDownloadBehavior',{behavior:'allowAndName',downloadPath:profile,eventsEnabled:true});
  const {targetId}=await command('Target.createTarget',{url:'about:blank'});
  const {sessionId}=await command('Target.attachToTarget',{targetId,flatten:true});
  await command('Page.enable',{},sessionId);
  await command('Page.navigate',{url:base + '/runs'},sessionId);
  for(let i=0;i<100 && !events.some(x=>x.method==='Page.loadEventFired' && x.sessionId===sessionId);i++) await sleep(100);
  assert.ok(events.some(x=>x.method==='Page.loadEventFired' && x.sessionId===sessionId),'page load timed out');
  const evaluation=await command('Runtime.evaluate',{expression:`document.querySelector('input[name="path"]').value='model/report.html';document.querySelector('form').requestSubmit();`},sessionId);
  assert.ok(!evaluation.exceptionDetails,'form submission failed');
  for(let i=0;i<100 && !events.some(x=>x.method==='Browser.downloadProgress' && x.params.state==='completed');i++) await sleep(100);
  const completed=events.find(x=>x.method==='Browser.downloadProgress' && x.params.state==='completed');assert.ok(completed,'download timed out');
  assert.ok(events.some(x=>x.method==='Browser.downloadWillBegin' && x.params.guid===completed.params.guid),'browser download event missing');
  const downloaded=await readFile(join(profile,completed.params.guid));
  assert.equal(createHash('sha256').update(downloaded).digest('hex'),createHash('sha256').update(expected).digest('hex'));
  } finally {
    if(ws) ws.close();
    if(child) {
      if(!spawnError && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      await childClosed;
    }
    await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}
