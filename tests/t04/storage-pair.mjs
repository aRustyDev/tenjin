import {startStorage} from '../p07/storage.mjs';

export async function withStoragePair(run, start=startStorage) {
  const acquired=[];
  try {
    acquired.push(await start());
    acquired.push(await start());
    return await run(...acquired);
  } finally {
    const results=await Promise.allSettled(acquired.reverse().map(storage=>storage.close()));
    const failure=results.find(result=>result.status==='rejected');
    if(failure) throw failure.reason;
  }
}
