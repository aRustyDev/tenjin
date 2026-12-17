import {test} from 'node:test';
import assert from 'node:assert/strict';
import {devtoolsSession} from './browser-recovered.mjs';
import {withChromeCleanup,waitForStopped} from './process-check.mjs';

for (const event of ['close', 'error']) test(`DevTools ${event} rejects pending and future commands`, async () => {
  const socket = new EventTarget();
  socket.readyState = WebSocket.OPEN;
  socket.send = () => {};
  const {command} = devtoolsSession(socket);
  const first = command('First');
  const second = command('Second');
  socket.dispatchEvent(new Event(event));
  await assert.rejects(first, /connection closed/);
  await assert.rejects(second, /connection closed/);
  await assert.rejects(command('Later'), /connection closed/);
});

test('DevTools command times out if Chrome stops responding', async () => {
  const socket = new EventTarget(); socket.readyState = WebSocket.OPEN; socket.send = () => {};
  await assert.rejects(devtoolsSession(socket, 10).command('Never'), /timed out/);
});

test('missing Chrome fails promptly and startup cleanup completes', async () => {
  const {openDevtools} = await import('./chrome.mjs');
  await assert.rejects(openDevtools('/tmp', {browser:'/nonexistent/tenjin-chrome',timeout:100}), /ENOENT/);
});

test('Chrome cleanup escalates when termination is ignored', async () => {
  const {EventEmitter} = await import('node:events');
  const {startChrome} = await import('./chrome.mjs');
  const child = new EventEmitter(); child.pid=123; child.exitCode=null; child.signalCode=null;
  const signals=[]; const signalGroup=(_pid,signal)=>{signals.push(signal); if(signal==='SIGKILL') {child.signalCode=signal; child.emit('close',null,signal);}};
  const chrome=startChrome([], {spawnProcess:()=>child,signalGroup});
  await chrome.stop(10);
  assert.deepEqual(signals,['SIGTERM','SIGKILL']);
});

test('DevTools startup timeout terminates the child', async () => {
  const {EventEmitter} = await import('node:events');
  const {mkdtemp,rm} = await import('node:fs/promises');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const {openDevtools} = await import('./chrome.mjs');
  const profile=await mkdtemp(join(tmpdir(),'tenjin-chrome-test-'));
  const child=new EventEmitter(); child.pid=123; child.exitCode=null; child.signalCode=null;
  const signals=[]; const signalGroup=(_pid,signal)=>{signals.push(signal);if(signal==='SIGTERM'){child.signalCode=signal;child.emit('close',null,signal);}};
  try {
    await assert.rejects(openDevtools(profile,{timeout:10,spawnProcess:()=>child,signalGroup}),/startup timed out/);
    assert.deepEqual(signals,['SIGTERM','SIGKILL']);
  } finally {await rm(profile,{recursive:true,force:true});}
});

test('Chrome cleanup kills an owned descendant that ignores SIGTERM', async () => {
  const {startChrome} = await import('./chrome.mjs');
  const script = `const {spawn}=require('node:child_process'); process.on('SIGTERM',()=>{}); const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{}); console.log('ready'); setInterval(()=>{},1000)"],{stdio:['ignore','pipe','inherit']}); child.stdout.once('data',()=>console.log(child.pid)); setInterval(()=>{},1000);`;
  const chrome=startChrome(['-e',script],{browser:process.execPath});
  await withChromeCleanup(chrome,async()=>{
    let output='';
    const pid=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('descendant did not start')),3000);
      chrome.child.stdout.on('data',chunk=>{output+=chunk;if(output.includes('\n')) {clearTimeout(timer);resolve(Number(output.trim()));}});
      chrome.child.once('error',error=>{clearTimeout(timer);reject(error);});
    });
    assert.ok(pid>0);
    await chrome.stop(100);
    await waitForStopped(pid);
  });
});

test('successful Chrome stop does not retain its timeout', async () => {
  const {spawnSync}=await import('node:child_process');
  const helper=new URL('./chrome.mjs',import.meta.url).href;
  const script=`import {startChrome} from ${JSON.stringify(helper)}; const c=startChrome(['-e','setInterval(()=>{},1000)'],{browser:process.execPath}); await c.stop(5000);`;
  const result=spawnSync(process.execPath,['--input-type=module','-e',script],{timeout:1500});
  assert.equal(result.error,undefined);assert.equal(result.status,0);
});
