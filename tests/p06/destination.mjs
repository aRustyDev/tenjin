import assert from 'node:assert/strict';

export function validateDestination(value, endpoint, bucket) {
  const url = new URL(value), base = new URL(endpoint);
  const prefix = base.pathname.replace(/\/$/, '') + '/' + encodeURIComponent(bucket) + '/generations/';
  assert.equal(url.origin, base.origin);
  assert.ok(url.pathname.startsWith(prefix));
  assert.match(url.pathname.slice(prefix.length), /^[A-Za-z0-9-]+$/);
  assert.equal(url.username, '');
  assert.equal(url.password, '');
  assert.equal(url.hash, '');
}
