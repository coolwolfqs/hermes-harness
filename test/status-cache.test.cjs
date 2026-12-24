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

test('status cache preserves last success and applies bounded failure backoff', () => {
  const dir = tempDir();
  const file = path.join(dir, 'status-cache.json');
  const t0 = 1800000000000;
  const cfg = { mode: 'local', profile: 'cindy', hermesPath: '/tmp/hermes' };
  const key = cache.keyFor(cfg, '');
  const successPayload = { ok: true, mode: 'local', target: 'profile cindy', output: 'Hermes Agent v1.2.3', version: 'Hermes Agent v1.2.3', timings: { versionMs: 10, acpCheckMs: 20, totalMs: 21 } };
  cache.set(key, successPayload, { file, now: t0 });

  const fail1 = cache.set(key, { ok: false, mode: 'local', errorCode: 'timeout', error: 'timed out' }, { file, now: t0 + 1000 });
  assert.equal(fail1.record.failureCount, 1);
  assert.equal(fail1.record.lastSuccessAt, t0);
  assert.equal(fail1.record.lastSuccessResult.output, 'Hermes Agent v1.2.3');
  assert.equal(fail1.ttlMs, 30000);
  assert.equal(fail1.nextRetryAt, t0 + 1000 + 30000);
  const hit1 = cache.get(key, { file, now: t0 + 2000 });
  assert.equal(hit1.fresh, true);
  assert.equal(hit1.failureCount, 1);
  assert.equal(hit1.lastSuccessAt, t0);
  assert.equal(hit1.lastSuccessResult.ok, true);
  assert.equal(hit1.nextRetryAt, t0 + 1000 + 30000);

  const fail2 = cache.set(key, { ok: false, mode: 'local', errorCode: 'timeout', error: 'timed out' }, { file, now: t0 + 31000 });
  assert.equal(fail2.record.failureCount, 2);
  assert.equal(fail2.ttlMs, 60000);
  assert.equal(fail2.record.lastSuccessAt, t0);
  const fail3 = cache.set(key, { ok: false, mode: 'local', errorCode: 'timeout', error: 'timed out' }, { file, now: t0 + 91000 });
  assert.equal(fail3.ttlMs, 120000);
  const fail4 = cache.set(key, { ok: false, mode: 'local', errorCode: 'timeout', error: 'timed out' }, { file, now: t0 + 211000 });
  assert.equal(fail4.ttlMs, 240000);
  const fail5 = cache.set(key, { ok: false, mode: 'local', errorCode: 'timeout', error: 'timed out' }, { file, now: t0 + 451000 });
  assert.equal(fail5.ttlMs, 300000);
  const fail6 = cache.set(key, { ok: false, mode: 'local', errorCode: 'timeout', error: 'timed out' }, { file, now: t0 + 751000 });
  assert.equal(fail6.ttlMs, 300000);
  assert.equal(fail6.record.failureCount, 6);
  assert.equal(fail6.record.lastSuccessAt, t0);

  const lock = cache.set(key, { ok: false, mode: 'local', errorCode: 'hermes-update-in-progress', error: 'Hermes update is in progress' }, { file, now: t0 + 760000 });
  assert.equal(lock.ttlMs, 15000);
  assert.equal(lock.record.failureCount, 7);
  assert.equal(lock.record.lastSuccessAt, t0);

  const recovered = cache.set(key, { ok: true, mode: 'local', output: 'Hermes Agent v1.2.4', version: 'Hermes Agent v1.2.4' }, { file, now: t0 + 780000 });
  assert.equal(recovered.record.failureCount, 0);
  assert.equal(recovered.record.lastSuccessAt, t0 + 780000);
  assert.equal(recovered.ttlMs, cache.TTL.successMs);
  assert.equal(cache.get(key, { file, now: t0 + 800000 }).record.lastSuccessAt, t0 + 780000);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('status cache migrates legacy v1 records and caps stored records', () => {
  const dir = tempDir();
  const file = path.join(dir, 'status-cache.json');
  const t0 = 1800000000000;
  const oldKey = 'a'.repeat(32);
  const failedKey = 'b'.repeat(32);
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    records: {
      [oldKey]: { storedAt: t0, result: { ok: true, mode: 'local', output: 'legacy ok', version: 'v1' } },
      [failedKey]: { storedAt: t0, result: { ok: false, mode: 'local', errorCode: 'timeout', error: 'timed out' } },
    },
  }));
  const migrated = cache.readCache(file);
  assert.equal(migrated.version, cache.CACHE_VERSION);
  assert.equal(migrated.records[oldKey].failureCount, 0);
  assert.equal(migrated.records[oldKey].lastSuccessAt, t0);
  assert.equal(migrated.records[oldKey].lastSuccessResult.output, 'legacy ok');
  assert.equal(migrated.records[failedKey].lastSuccessAt, null);
  assert.equal(cache.get(oldKey, { file, now: t0 + 1000 }).lastSuccessAt, t0);

  // A legacy failed record has no earlier success to fabricate.
  cache.set(failedKey, { ok: true, mode: 'local', output: 'new ok' }, { file, now: t0 + 5000 });
  assert.equal(cache.readCache(file).records[failedKey].lastSuccessAt, t0 + 5000);

  // Touch more than MAX_RECORDS keys; the cache retains only the newest ones.
  const keys = [];
  for (let i = 0; i < cache.MAX_RECORDS + 8; i++) {
    const key = cache.keyFor({ mode: 'local', profile: 'p' + i }, '');
    keys.push(key);
    cache.set(key, { ok: true, mode: 'local', output: 'ok ' + i }, { file, now: t0 + 10000 + i });
  }
  const capped = cache.readCache(file);
  assert.equal(Object.keys(capped.records).length, cache.MAX_RECORDS);
  assert.ok(capped.records[keys[keys.length - 1]]);
  assert.equal(capped.records[keys[0]], undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('status cache safely falls back when the persisted file is oversized and rewrites it', () => {
  const dir = tempDir();
  const file = path.join(dir, 'status-cache.json');
  const t0 = 1800000000000;
  fs.writeFileSync(file, '{"version":2,"records":{"' + 'a'.repeat(32) + '":{"storedAt":' + t0 + ',"result":{"ok":true,"output":"' + 'x'.repeat(cache.MAX_CACHE_BYTES + 100) + '"}}}}');
  const key = cache.keyFor({ mode: 'local', profile: 'cindy' }, '');
  assert.deepEqual(cache.get(key, { file, now: t0 }).record, null);
  cache.set(key, { ok: true, mode: 'local', output: 'recovered' }, { file, now: t0 });
  const rewritten = cache.readCache(file);
  assert.equal(rewritten.version, cache.CACHE_VERSION);
  assert.equal(rewritten.records[key].result.output, 'recovered');
  assert.ok(fs.statSync(file).size < cache.MAX_CACHE_BYTES);
  fs.rmSync(dir, { recursive: true, force: true });
});
