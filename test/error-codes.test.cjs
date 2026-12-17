'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const codes = require('../node/error-codes.cjs');

test('error code catalog is unique, canonical and normalizes aliases safely', () => {
  assert.equal(new Set(codes.CODES).size, codes.CODES.length);
  for (const code of codes.CODES) assert.match(code, /^[a-z][a-zA-Z0-9-]{1,63}$/);
  assert.equal(codes.normalizeErrorCode('invalid-profile'), 'invalid-profile');
  assert.equal(codes.normalizeErrorCode('invalid-base-url'), 'invalid-baseUrl');
  assert.equal(codes.normalizeErrorCode('missing-api-token'), 'missing-token');
  assert.equal(codes.normalizeErrorCode('raw sqlite failure'), 'worker-failed');
  assert.equal(codes.normalizeErrorCode('raw failure', 'sync-failed'), 'sync-failed');
  assert.equal(codes.normalizeErrorCode('', 'not-known'), 'worker-failed');
});

test('errorResult keeps stable code and redacts raw exception messages', () => {
  const result = codes.errorResult('config-write-failed', new Error('Authorization: Bearer abc.def token=leak https://u:p@example.test/v1'), { providerId: 'newapi' });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'config-write-failed');
  assert.equal(result.providerId, 'newapi');
  assert.ok(result.message);
  assert.ok(!result.message.includes('abc.def'));
  assert.ok(!result.message.includes('leak'));
  assert.ok(!result.message.includes('u:p@'));
  assert.equal(result.message.includes('[REDACTED]'), true);
  assert.equal(codes.safeErrorMessage('x'.repeat(500)).length, 200);
});
