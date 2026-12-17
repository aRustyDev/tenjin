import {spawn} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export async function waitForDevTools(read, checkProcess, wait, attempts=300, interval=100, deadline=Infinity) {
  for (let attempt=0; attempt<attempts; attempt++) {
    checkProcess();
    if(Date.now()>=deadline) break;
    let lines;
    let timer;
    try {
      const pending=Promise.resolve().then(read);
      lines=Number.isFinite(deadline) ? await Promise.race([pending,new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(new Error('Chrome DevTools startup timed out before the endpoint deadline')),Math.max(1,deadline-Date.now()));
      })]) : await pending;
    }
    catch (error) { if(error.code!=='ENOENT') throw error; }
    finally {clearTimeout(timer);}
    if(Date.now()>=deadline) break;
    const match=/^(\d{1,5})\r?\n(\/devtools\/browser\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\s*$/i.exec(lines ?? '');
    if(match && Number(match[1])>0 && Number(match[1])<=65535)
      return {port:Number(match[1]),browserPath:match[2]};
    await wait(Math.min(interval,Math.max(0,deadline-Date.now())));
  }
  checkProcess();
  throw Error('Chrome DevTools startup timed out before the endpoint deadline');
}
export function startChrome(args, {browser=process.env.CHROME || '/Applications/Google Chrome Dev.app/Contents/MacOS/Google Chrome Dev', spawnProcess=spawn, signalGroup=process.kill, stdio}={}) {
  const child=spawnProcess(browser,args,{stdio,detached:true});
  let error;
  child.on('error', value=>{error=value;});
  const closed=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
  const signal=kind=>{
    if(!child.pid) return;
    try { signalGroup(-child.pid,kind); } catch(error) { if(error.code!=='ESRCH') throw error; }
  };
  const wait=async timeout=>{
    let timer;
    try { return await Promise.race([closed,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),timeout);})]); }
    finally {clearTimeout(timer);}
  };
  let stopping;
  function stop(timeout=2000) {
    return stopping ||= (async()=>{
    if(!error) signal('SIGTERM');
    let result=await wait(timeout);
    // Even if the leader exited, descendants may still be alive in its group.
    if(!error) signal('SIGKILL');
    if(!result) result=await wait(timeout);
    if(!result) throw new Error('Chrome did not terminate after SIGKILL');
    return result;
    })();
  }
  return {child,closed,stop,get error(){return error;}};
}
export async function openDevtools(profile, options={}) {
  const timeout=options.timeout ?? 30000;
  const chrome=startChrome(['--headless','--disable-gpu','--no-sandbox','--disable-background-networking','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{stdio:'ignore',...options});
  try {
    const deadline=Date.now()+timeout;
    const {port,browserPath}=await waitForDevTools(()=>readFile(join(profile,'DevToolsActivePort'),'utf8'),()=>{
      if(chrome.error) throw chrome.error;
      if(chrome.child.exitCode !== null || chrome.child.signalCode !== null) throw new Error('Chrome exited before opening DevTools');
    },pause,Math.max(1,Math.ceil(timeout/50)),50,deadline);
    const ws=new WebSocket(`ws://127.0.0.1:${port}${browserPath}`);
    try {
      await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error('Chrome DevTools connection timed out')),Math.max(1,deadline-Date.now()));
        ws.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
        ws.addEventListener('error',()=>{clearTimeout(timer);reject(new Error('Chrome DevTools connection failed'));},{once:true});
      });
    } catch(error) { ws.close(); throw error; }
    return {ws,chrome};
  } catch(error) { await chrome.stop(); throw error; }
}
