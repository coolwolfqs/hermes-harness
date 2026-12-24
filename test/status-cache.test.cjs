'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cache = require('../node/status-cache.cjs');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-status-cache-'));
}

test('status cache separates configs, redacts values and uses success/failure/update-lock TTLs', () => {
  const dir = tempDir();
  const file = path.join(dir, 'nested', 'status-cache.json');
  const t0 = 1800000000000;
  const local = { mode: 'local', profile: 'cindy', hermesPath: '/tmp/hermes' };
  const ssh = { mode: 'ssh', profile: 'cindy', sshHost: 'root@10.1.1.55' };
  const http = { mode: 'http', baseUrl: 'https://hermes.example.test/v1', allowInsecureHttp: false };

  const localKey = cache.keyFor(local, '');
  assert.notEqual(localKey, cache.keyFor(ssh, ''));
  assert.notEqual(localKey, cache.keyFor(http, cache.tokenDigest('token-a')));
  assert.notEqual(cache.keyFor(http, cache.tokenDigest('token-a')), cache.keyFor(http, cache.tokenDigest('token-b')));

  const success = cache.set(localKey, {
    ok: true, mode: 'local', target: 'profile cindy',
    output: 'Hermes Agent v1.2.3\nAuthorization: Bearer secret-token',
    error: 'password=hidden', version: 'Hermes Agent v1.2.3',
    timings: { versionMs: 12, acpCheckMs: 34, totalMs: 35 },
  }, { file, now: t0 });
  assert.equal(success.ttlMs, cache.TTL.successMs);
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!raw.includes('secret-token'));
  assert.ok(!raw.includes('hidden'));
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  const hit = cache.get(localKey, { file, now: t0 + 1000 });
  assert.equal(hit.fresh, true);
  assert.equal(hit.record.result.ok, true);
  assert.deepEqual(hit.record.result.timings, { versionMs: 12, acpCheckMs: 34, totalMs: 35 });
  assert.ok(!hit.record.result.output.includes('secret-token'));
  assert.equal(cache.get(localKey, { file, now: t0 + cache.TTL.successMs + 1 }).fresh, false);

  const failedKey = cache.keyFor(local, 'other');
  cache.set(failedKey, { ok: false, mode: 'local', errorCode: 'timeout', error: 'timed out' }, { file, now: t0 });
  assert.equal(cache.ttlFor({ ok: false, errorCode: 'timeout' }), cache.TTL.failureMs);
  assert.equal(cache.get(failedKey, { file, now: t0 + 1000 }).fresh, true);
  assert.equal(cache.get(failedKey, { file, now: t0 + cache.TTL.failureMs + 1 }).fresh, false);

  const lockKey = cache.keyFor(local, 'lock');
  cache.set(lockKey, { ok: false, mode: 'local', errorCode: 'hermes-update-in-progress', error: 'Hermes update is in progress' }, { file, now: t0 });
  assert.equal(cache.ttlFor({ ok: false, errorCode: 'hermes-update-in-progress' }), cache.TTL.updateLockMs);
  assert.equal(cache.get(lockKey, { file, now: t0 + 1000 }).fresh, true);
  assert.equal(cache.get(lockKey, { file, now: t0 + cache.TTL.updateLockMs + 1 }).fresh, false);

  fs.writeFileSync(file, '{broken json');
  assert.deepEqual(cache.get(localKey, { file, now: t0 }).record, null);

  // Structurally invalid records are ignored and a later set rewrites a valid file.
  fs.writeFileSync(file, JSON.stringify({ version: 1, records: {
    ['a'.repeat(32)]: { storedAt: 'not-a-time', result: { ok: true } },
    ['b'.repeat(32)]: { storedAt: t0, result: 'broken' },
  } }));
  assert.deepEqual(cache.get('a'.repeat(32), { file, now: t0 }).record, null);
  assert.deepEqual(cache.get('b'.repeat(32), { file, now: t0 }).record, null);
  cache.set(localKey, { ok: true, mode: 'local', output: 'recovered' }, { file, now: t0 });
  const rewritten = cache.readCache(file);
  assert.equal(rewritten.version, cache.CACHE_VERSION);
  assert.equal(rewritten.records[localKey].result.output, 'recovered');
  fs.rmSync(dir, { recursive: true, force: true });
});
