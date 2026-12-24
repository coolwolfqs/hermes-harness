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

test('createOperationId and toStructuredError map ACP, HTTP and worker errors safely', () => {
  const opId = codes.createOperationId('diag');
  assert.match(opId, /^diag-[0-9a-f]{12}$/);
  assert.match(codes.createOperationId('BAD!'), /^op-[0-9a-f]{12}$/);

  assert.equal(codes.mapSourceErrorCode(-32601), 'unavailable');
  assert.equal(codes.mapSourceErrorCode(-32602), 'invalid-request');
  assert.equal(codes.mapSourceErrorCode(-32603), 'worker-failed');
  assert.equal(codes.mapSourceErrorCode(401), 'missing-token');
  assert.equal(codes.mapSourceErrorCode(403), 'missing-token');
  assert.equal(codes.mapSourceErrorCode(429), 'unavailable');
  assert.equal(codes.mapSourceErrorCode(504), 'timeout');

  const structured = codes.toStructuredError(504, new Error('Bearer secret-xyz timed out'), { operationId: opId });
  assert.equal(structured.code, 'timeout');
  assert.equal(structured.retryable, true);
  assert.equal(structured.suggestion, 'http-reachability');
  assert.equal(structured.operationId, opId);
  assert.ok(!structured.message.includes('secret-xyz'));

  const authErr = codes.toStructuredError(401, 'unauthorized');
  assert.equal(authErr.code, 'missing-token');
  assert.equal(authErr.retryable, false);
  assert.equal(authErr.suggestion, 'http-token');

  const lockErr = codes.toStructuredError('hermes-update-in-progress', 'Hermes update is in progress');
  assert.equal(lockErr.code, 'hermes-update-in-progress');
  assert.equal(lockErr.retryable, true);
  assert.equal(lockErr.suggestion, 'hermes-update');
});
