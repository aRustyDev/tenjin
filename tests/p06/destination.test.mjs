import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateDestination } from './destination.mjs';

const origin = 'https://abcd.r2.cloudflarestorage.com';
const check = url => validateDestination(url, origin, 'isolated');
test('only the expected R2 origin, bucket and generation can receive bytes', () => {
  assert.doesNotThrow(() => check(origin + '/isolated/generations/abc-123?signature=fixture'));
  for (const url of [
    'https://outside.invalid/isolated/generations/abc',
    origin + '/other/generations/abc',
    origin + '/isolated/generations/abc/child',
    origin + '/isolated/generations/%2e%2e',
    'https://user@abcd.r2.cloudflarestorage.com/isolated/generations/abc',
    origin + '/isolated/generations/abc#fragment',
  ]) assert.throws(() => check(url));
});
