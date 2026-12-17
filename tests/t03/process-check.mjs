import {spawnSync} from 'node:child_process';

export function processState(pid, inspect=spawnSync) {
  const result=inspect('ps',['-o','stat=','-p',String(pid)],{encoding:'utf8'});
  if(result.error) throw result.error;
  if(result.signal) throw new Error(`ps terminated by ${result.signal}`);
  if(result.status===1 && !result.stdout.trim() && !result.stderr.trim()) return 'absent';
  if(result.status!==0) throw new Error(`ps failed with status ${result.status}: ${result.stderr.trim()}`);
  const state=result.stdout.trim();
  if(!state) throw new Error('ps returned an empty process state');
  return state;
}

export async function waitForStopped(pid, {timeout=2000, readState=processState, interval=25}={}) {
  const deadline=Date.now()+timeout;
  while(true) {
    const state=readState(pid);
    if(state==='absent' || state.startsWith('Z')) return;
    if(Date.now()>=deadline) throw new Error(`descendant still running: ${state}`);
    await new Promise(resolve=>setTimeout(resolve,interval));
  }
}

export async function withChromeCleanup(chrome, run) {
  try { return await run(); } finally { await chrome.stop(100); }
}
