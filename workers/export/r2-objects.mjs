import {MAX_OBJECT_BYTES} from './local-workflow.mjs';

// Adapter for an explicitly bound R2 bucket. The caller controls whether the
// binding is local or remote. Conditional creation avoids overwrite races.
export function r2Objects(bucket) {
  return {
    async get(key) {
      const object = await bucket.get(key);
      if (object !== null && object.size > MAX_OBJECT_BYTES) {
        await object.body?.cancel();
        throw Error('export object too large');
      }
      return object === null ? null : new Uint8Array(await object.arrayBuffer());
    },
    async putIfAbsent(key, bytes) {
      if (bytes.byteLength > MAX_OBJECT_BYTES) throw Error('export object too large');
      return (await bucket.put(key, bytes, {onlyIf: new Headers({'If-None-Match': '*'})})) !== null;
    },
  };
}
