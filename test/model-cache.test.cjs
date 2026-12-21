'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cache = require('../node/model-cache.cjs');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-model-cache-'));
}

test('disk cache separates local, ssh and http records with source-specific policies', () => {
  const dir = tempDir();
  const file = path.join(dir, 'nested', 'model-cache.json');
  const t0 = 1800000000000;
  const localCfg = { mode: 'local', profile: 'cindy', hermesPath: '' };
  const sshCfg = { mode: 'ssh', profile: 'cindy', sshProfile: 'work', sshHost: 'root@10.1.1.55', sshPort: '2222' };
  const httpCfg = { mode: 'http', profile: 'cindy', baseUrl: 'http://10.1.1.22:3000/v1' };

  assert.equal(cache.sourceOf(localCfg), 'local');
  assert.equal(cache.sourceOf(sshCfg), 'ssh');
  assert.equal(cache.sourceOf(httpCfg), 'http');
  assert.equal(cache.policyFor(localCfg).kind, 'acp');
  assert.equal(cache.policyFor(sshCfg).kind, 'acp');
  assert.equal(cache.policyFor(httpCfg).kind, 'http');
  assert.notEqual(cache.policyFor(localCfg).freshTtlMs, cache.policyFor(httpCfg).freshTtlMs);
  assert.notEqual(cache.keyFor(localCfg), cache.keyFor(sshCfg));
  assert.notEqual(cache.keyFor(localCfg), cache.keyFor(httpCfg));

  cache.recordSuccess(localCfg, [{ id: 'local-m1', name: 'm1', secretField: 'do-not-store' }], { modelCacheFile: file, now: t0 });
  cache.recordSuccess(sshCfg, [{ id: 'ssh-m2', name: 'm2' }], { modelCacheFile: file, now: t0 + 1000 });
  cache.recordSuccess(httpCfg, [{ id: 'http-m3', name: 'm3', group: 'pi', efforts: ['low', 'high'] }], { modelCacheFile: file, now: t0 + 2000 });

  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!raw.includes('secretField'));
  assert.ok(!raw.includes('do-not-store'));
  assert.ok(!raw.includes('Bearer'));
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
  const parsed = JSON.parse(raw);
  assert.equal(parsed.version, cache.CACHE_VERSION);
  assert.equal(Object.keys(parsed.records).length, 3);

  const localEntry = cache.getEntry(localCfg, { modelCacheFile: file });
  assert.equal(localEntry.models[0].id, 'local-m1');
  assert.equal(localEntry.models[0].secretField, undefined);
  assert.equal(localEntry.models[0].description, undefined);

  const localFresh = cache.statusFor(localCfg, { modelCacheFile: file, now: t0 + 5 * 60 * 1000 });
  assert.equal(localFresh.source, 'local');
  assert.equal(localFresh.kind, 'acp');
  assert.equal(localFresh.hasCache, true);
  assert.equal(localFresh.fresh, true);
  assert.equal(localFresh.stale, false);
  assert.equal(localFresh.modelCount, 1);
  assert.equal(localFresh.updatedAt, t0);
  assert.equal(localFresh.ttlMs, cache.POLICIES.local.freshTtlMs);
  assert.equal(localFresh.nextRefreshAt, t0 + cache.POLICIES.local.freshTtlMs);

  const httpFresh = cache.statusFor(httpCfg, { modelCacheFile: file, now: t0 + 2000 + 60 * 1000 });
  assert.equal(httpFresh.source, 'http');
  assert.equal(httpFresh.kind, 'http');
  assert.equal(httpFresh.fresh, true);
  const httpStale = cache.statusFor(httpCfg, { modelCacheFile: file, now: t0 + 2000 + cache.POLICIES.http.freshTtlMs + 1 });
  assert.equal(httpStale.fresh, false);
  assert.equal(httpStale.stale, true);
  assert.equal(httpStale.nextRefreshAt, t0 + 2000 + cache.POLICIES.http.freshTtlMs + 1);

  const sshEntry = cache.getEntry(sshCfg, { modelCacheFile: file });
  assert.deepEqual(sshEntry.models, [{ id: 'ssh-m2', name: 'm2' }]);
  const httpEntry = cache.getEntry(httpCfg, { modelCacheFile: file });
  assert.deepEqual(httpEntry.models[0].efforts, ['low', 'high']);
});

test('failure keeps cached models, records redacted error and throttles retries', () => {
  const dir = tempDir();
  const file = path.join(dir, 'model-cache.json');
  const cfg = { mode: 'local', profile: 'cindy' };
  const t0 = 1800000000000;
  cache.recordSuccess(cfg, [{ id: 'm1', name: 'm1' }], { modelCacheFile: file, now: t0 });

  const failedAt = t0 + 31 * 60 * 1000;
  cache.recordFailure(cfg, 'Authorization: Bearer supersecret token=leak-me', { modelCacheFile: file, now: failedAt });
  const entry = cache.getEntry(cfg, { modelCacheFile: file });
  assert.deepEqual(entry.models, [{ id: 'm1', name: 'm1' }]);
  assert.equal(entry.updatedAt, t0);
  assert.equal(entry.lastAttemptAt, failedAt);
  assert.ok(!entry.lastError.includes('supersecret'));
  assert.ok(!entry.lastError.includes('leak-me'));

  const status = cache.statusFor(cfg, { modelCacheFile: file, now: failedAt + 1000 });
  assert.equal(status.hasCache, true);
  assert.equal(status.fresh, false);
  assert.equal(status.stale, true);
  assert.ok(status.lastError);
  assert.equal(status.nextRefreshAt, failedAt + cache.POLICIES.local.failureRetryMs);

  assert.equal(cache.isFresh(entry, cache.policyFor(cfg), failedAt + 1000), false);
  assert.equal(cache.shouldThrottleFailure(entry, cache.policyFor(cfg), failedAt + 1000), true);
  assert.equal(cache.shouldThrottleFailure(entry, cache.policyFor(cfg), failedAt + cache.POLICIES.local.failureRetryMs + 1), false);

  cache.recordSuccess(cfg, [{ id: 'm2', name: 'm2' }], { modelCacheFile: file, now: failedAt + 120000 });
  const recovered = cache.getEntry(cfg, { modelCacheFile: file });
  assert.deepEqual(recovered.models, [{ id: 'm2', name: 'm2' }]);
  assert.equal(recovered.lastError, null);
  assert.equal(cache.statusFor(cfg, { modelCacheFile: file, now: failedAt + 120000 }).fresh, true);
});

test('missing or corrupt cache is treated as empty and recordSuccess ignores empty catalogs', () => {
  const dir = tempDir();
  const file = path.join(dir, 'model-cache.json');
  const cfg = { mode: 'local', profile: 'cindy' };
  assert.deepEqual(cache.readCache({ modelCacheFile: file }), { version: cache.CACHE_VERSION, records: {} });
  fs.writeFileSync(file, '{not json');
  assert.deepEqual(cache.readCache({ modelCacheFile: file }), { version: cache.CACHE_VERSION, records: {} });
  assert.equal(cache.recordSuccess(cfg, [], { modelCacheFile: file, now: 1000 }), null);
  assert.equal(cache.statusFor(cfg, { modelCacheFile: file, now: 1000 }).hasCache, false);

  const cleaned = cache.cleanModels([
    { id: ' a ', name: 'A', description: ' desc ', group: 'g', efforts: ['low', 'low', 3], extra: 'drop' },
    { id: 'a', name: 'duplicate' },
    { id: '', name: 'empty' },
  ]);
  assert.deepEqual(cleaned, [{ id: 'a', name: 'A', description: 'desc', group: 'g', efforts: ['low', 'low'] }]);
  fs.rmSync(dir, { recursive: true, force: true });
});
