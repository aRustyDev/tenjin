// Adapter for an explicitly bound R2 bucket. The caller controls whether the
// binding is local or remote. Conditional creation avoids overwrite races.
export function r2Objects(bucket) {
  return {
    async get(key) {
      const object = await bucket.get(key);
      return object === null ? null : new Uint8Array(await object.arrayBuffer());
    },
    async putIfAbsent(key, bytes) {
      return (await bucket.put(key, bytes, {onlyIf: new Headers({'If-None-Match': '*'})})) !== null;
    },
  };
}
