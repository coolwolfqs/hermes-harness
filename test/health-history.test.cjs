'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const history = require('../node/health-history.cjs');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-health-history-'));
}

test('health history deduplicates consecutive states, rolls at 20 and stays redacted', () => {
  const dir = tempDir();
  const file = path.join(dir, 'health-history.json');
  const t0 = 1800000000000;
  const opts = { historyFile: file };
  const base = {
    at: t0, state: 'healthy', reasonCode: 'all-good', mode: 'local', targetLabel: 'Host · work',
    failureCount: 0, lastSuccessAt: t0 - 1000, lastError: '',
    components: { hermes: 'healthy', profile: 'healthy', gateway: 'healthy', modelCache: 'healthy', providerSync: 'healthy', updateLock: 'healthy' },
    driftKinds: [],
  };
  const first = history.recordHealth(base, opts);
  assert.equal(first.recorded, true);
  assert.equal(first.summary.count, 1);
  const repeat = history.recordHealth(Object.assign({}, base, { at: t0 + 500 }), opts);
  assert.equal(repeat.recorded, false);
  assert.equal(history.list(opts).length, 1);

  const degraded = history.recordHealth(Object.assign({}, base, {
    at: t0 + 1000, state: 'degraded', reasonCode: 'provider-drift', failureCount: 1,
    lastError: 'Authorization: Bearer secret-token api_key=hidden-value',
    targetLabel: 'Host · token=topsecret',
    components: Object.assign({}, base.components, { providerSync: 'drift', bogus: 'healthy' }),
    driftKinds: ['baseUrl', 'unknown-kind', 'models'],
  }), opts);
  assert.equal(degraded.recorded, true);
  assert.equal(degraded.summary.count, 2);
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  const raw = JSON.stringify(stored);
  assert.ok(!raw.includes('secret-token'));
  assert.ok(!raw.includes('hidden-value'));
  assert.ok(!raw.includes('topsecret'));
  assert.ok(!raw.includes('bogus'));
  assert.deepEqual(stored.entries[0].driftKinds, ['baseUrl', 'models']);
  assert.equal(stored.entries[0].components.providerSync, 'drift');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  for (let i = 0; i < 25; i++) {
    history.recordHealth(Object.assign({}, base, {
      at: t0 + 2000 + i * 1000,
      state: i % 2 === 0 ? 'blocked' : 'degraded',
      reasonCode: i % 2 === 0 ? 'gateway-stopped' : 'model-cache-stale',
      failureCount: i + 1,
      gateway: undefined,
      components: Object.assign({}, base.components, { gateway: i % 2 === 0 ? 'blocked' : 'healthy' }),
    }), opts);
  }
  const list = history.list(opts);
  assert.equal(list.length, history.MAX_ENTRIES);
  assert.equal(list[0].at, t0 + 2000 + 24 * 1000);
  assert.equal(list[list.length - 1].at, t0 + 2000 + 5 * 1000);
  const sum = history.summary(list);
  assert.equal(sum.count, 20);
  assert.equal(sum.lastState, 'blocked');
  assert.ok(sum.unhealthyCount > 0);
  assert.ok(sum.blockedCount > 0);
  const cleared = history.clear(opts);
  assert.equal(cleared.ok, true);
  assert.deepEqual(history.list(opts), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('health history recovers from corrupt, wrong-version and oversized files and rewrites them', () => {
  const dir = tempDir();
  const file = path.join(dir, 'health-history.json');
  const opts = { historyFile: file };
  const entry = { at: 1800000000000, state: 'healthy', reasonCode: 'all-good', mode: 'local' };

  fs.writeFileSync(file, '{broken');
  assert.deepEqual(history.list(opts), []);
  fs.writeFileSync(file, JSON.stringify({ version: 99, entries: [entry] }));
  assert.deepEqual(history.list(opts), []);
  fs.writeFileSync(file, JSON.stringify({ version: 1, entries: [{ at: 'bad', state: 'healthy' }, { at: 1, state: 'weird' }] }));
  assert.deepEqual(history.list(opts), []);
  fs.writeFileSync(file, '{"version":1,"entries":[{"at":1,"state":"healthy","reasonCode":"' + 'x'.repeat(history.MAX_FILE_BYTES + 100) + '"}]}');
  assert.deepEqual(history.list(opts), []);

  const recorded = history.recordHealth(entry, opts);
  assert.equal(recorded.recorded, true);
  assert.equal(recorded.persisted, true);
  const rewritten = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(rewritten.version, 1);
  assert.equal(rewritten.entries.length, 1);
  assert.equal(rewritten.entries[0].state, 'healthy');
  fs.rmSync(dir, { recursive: true, force: true });
});
