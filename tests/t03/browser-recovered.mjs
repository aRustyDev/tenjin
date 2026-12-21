import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,rm,mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDevtools} from './chrome.mjs';
export {waitForDevTools} from './chrome.mjs';

export function devtoolsSession(ws, timeout=10000) {
  let next=0, failure;
  const pending=new Map(), events=[];
  const fail=()=>{
    failure ||= new Error('Chrome DevTools connection closed');
    for(const promise of pending.values()) { clearTimeout(promise.timer); promise.reject(failure); }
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
      clearTimeout(promise.timer);
      if(msg.error) promise.reject(Error(msg.error.message)); else promise.resolve(msg.result);
    } else events.push(msg);
  });
  const command=(method,params={},sessionId)=>new Promise((resolve,reject)=>{
    if(failure || ws.readyState !== WebSocket.OPEN) return reject(failure || new Error('Chrome DevTools connection is not open'));
    const id=++next;
    const timer=setTimeout(()=>{pending.delete(id);reject(new Error(`Chrome DevTools ${method} timed out`));},timeout);
    pending.set(id,{resolve,reject,timer});
    try { ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})})); }
    catch(error) { pending.delete(id); clearTimeout(timer); reject(error); }
  });
  return {command,events};
}

export async function browserDownload(base, path, expected, setRead) {
  const profile=await mkdtemp(join(tmpdir(),'tenjin-joined-browser-'));
  let chrome,ws;
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  try {
  ({chrome,ws}=await openDevtools(profile));
  const {command,events}=devtoolsSession(ws);
  await command('Browser.setDownloadBehavior',{behavior:'allowAndName',downloadPath:profile,eventsEnabled:true});
  const {targetId}=await command('Target.createTarget',{url:'about:blank'});
  const {sessionId}=await command('Target.attachToTarget',{targetId,flatten:true});
  await command('Page.enable',{},sessionId);
  const evaluate=async expression=>{
    const evaluation=await command('Runtime.evaluate',{expression,returnByValue:true},sessionId);
    assert.ok(!evaluation.exceptionDetails,'browser evaluation failed');
    return evaluation.result.value;
  };
  const waitForLoad=async start=>{
    for(let i=0;i<100;i++) {
      if(events.slice(start).some(x=>x.method==='Page.loadEventFired' && x.sessionId===sessionId)) return;
      await sleep(100);
    }
    throw Error('page load timed out');
  };
  const inspectRuns=async visible=>{
    const start=events.length;
    await command('Page.navigate',{url:base + '/runs'},sessionId);
    await waitForLoad(start);
    const state=await evaluate(`({
      hydrated:document.documentElement.dataset.hydrated,
      count:document.querySelector('#run-count').textContent,
      suggestions:Array.from(document.querySelectorAll('#run-suggestions li'),el=>el.textContent),
      runs:Array.from(document.querySelectorAll('input[name="run"]'),el=>el.value),
      hidden:document.documentElement.outerHTML.includes('hidden-neighbor')
    })`);
    assert.deepEqual(state,{hydrated:'true',count:visible?'1':'0',
      suggestions:visible?['report run']:[],runs:visible?['run1']:[],hidden:false});
  };
  const submit=()=>evaluate(`document.querySelector('input[name="path"]').value=${JSON.stringify(path)};
    document.querySelector('form').requestSubmit();`);
  // A stale rendered form cannot authorize a fresh URL after grant withdrawal.
  await inspectRuns(true);
  await setRead(false);
  try {
    const start=events.length;
    await submit();
    await waitForLoad(start);
    assert.equal(await evaluate('document.body.textContent.trim()'),'Download unavailable');
    assert.equal(events.some(x=>x.method==='Browser.downloadWillBegin'),false);
    await inspectRuns(false);
  } finally { await setRead(true); }
  await inspectRuns(true);
  await submit();
  for(let i=0;i<100 && !events.some(x=>x.method==='Browser.downloadProgress' && x.params.state==='completed');i++) await sleep(100);
  const completed=events.find(x=>x.method==='Browser.downloadProgress' && x.params.state==='completed');assert.ok(completed,'download timed out');
  assert.ok(events.some(x=>x.method==='Browser.downloadWillBegin' && x.params.guid===completed.params.guid),'browser download event missing');
  const downloaded=await readFile(join(profile,completed.params.guid));
  assert.equal(createHash('sha256').update(downloaded).digest('hex'),createHash('sha256').update(expected).digest('hex'));
  } finally {
    if(ws) ws.close();
    try { if(chrome) await chrome.stop(); } finally { await rm(profile,{recursive:true,force:true}); }
  }
}
