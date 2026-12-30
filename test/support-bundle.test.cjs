'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const supportBundle = require('../node/support-bundle.cjs');
const healthHistory = require('../node/health-history.cjs');
const syncHistory = require('../node/sync-history.cjs');
const diagnosticsHistory = require('../node/diagnostics-history.cjs');

const ROOT = path.resolve(__dirname, '..');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-support-bundle-'));
}

function spawnWorker(env) {
  const proc = spawn(process.execPath, [path.join(ROOT, 'node', 'worker.cjs')], {
    env: Object.assign({}, process.env, env),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buffer = '';
  let nextId = 1;
  const pending = new Map();
  proc.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || 'rpc-error'));
        else resolve(msg);
      }
    }
  });
  return {
    call(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + '\n');
      });
    },
    stop() {
      try { proc.stdin.end(); } catch { /* ignore */ }
      try { proc.kill(); } catch { /* ignore */ }
    },
  };
}

test('support bundle includes histories, platform metadata and redacts secrets', () => {
  const now = new Date('2026-12-30T10:11:12.000Z');
  const fakeSecret = 'sk-supersecret1234567890';
  const fakePassword = 'my-password-value';
  const fakePem = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0\n-----END PRIVATE KEY-----';

  const built = supportBundle.buildSupportBundle({
    now,
    pluginVersion: '1.21.0',
    platform: { platform: 'darwin', release: '24.0.0', arch: 'arm64', node: 'v24.0.0' },
    config: {
      mode: 'http',
      baseUrl: 'http://user:pass@example.com:8080',
      allowInsecureHttp: true,
      apiToken: fakeSecret,
    },
    health: {
      state: 'degraded',
      reasonCode: 'provider-drift',
      mode: 'http',
      lastError: 'Bearer ' + fakeSecret + ' password=' + fakePassword,
      components: { hermes: { state: 'healthy' }, providerSync: { state: 'drift' } },
      token: fakeSecret,
    },
    healthEntries: [{
      at: now.getTime() - 60000,
      state: 'degraded',
      reasonCode: 'provider-drift',
      mode: 'http',
      lastError: 'token=' + fakeSecret,
    }],
    syncEntries: [{
      at: now.getTime() - 30000,
      ok: true,
      providerId: 'acme',
      profile: 'default',
      scope: 'url',
      changed: false,
      repeatCount: 5,
      baseUrl: 'https://api.example.com/v1',
    }],
    diagnosticsEntries: [{
      at: now.getTime() - 10000,
      ok: false,
      mode: 'http',
      pluginVersion: '1.21.0',
      issueCount: 1,
      suggestionCount: 1,
      error: 'auth failed',
      report: 'Hermes diagnostics\nAuthorization: Bearer ' + fakeSecret + '\n' + fakePem,
    }],
  });

  assert.equal(built.ok, true);
  assert.equal(built.schemaVersion, 1);
  assert.match(built.filename, /^hermes-harness-support-\d{8}-\d{6}\.json$/);
  assert.equal(built.truncated, false);
  const parsed = JSON.parse(built.text);
  assert.equal(parsed.pluginVersion, '1.21.0');
  assert.equal(parsed.platform.platform, 'darwin');
  assert.equal(parsed.config.allowInsecureHttp, false);
  assert.equal(parsed.config.apiToken, undefined);
  assert.equal(parsed.health.token, undefined);
  assert.equal(parsed.healthHistory.summary.count, 1);
  assert.equal(parsed.syncHistory.summary.count, 1);
  assert.equal(parsed.syncHistory.summary.repeatedTotal, 5);
  assert.equal(parsed.diagnosticsHistory.summary.count, 1);
  assert.ok(!built.text.includes(fakeSecret));
  assert.ok(!built.text.includes(fakePassword));
  assert.ok(!built.text.includes('MIIEvQIBADANBgkqhkiG9w0'));
  assert.ok(!built.text.includes('user:pass@'));
  assert.match(parsed.latestDiagnosticReport, /\[REDACTED PRIVATE KEY\]/);
});

test('support bundle truncates oversized payloads and marks truncatedSections', () => {
  const now = Date.now();
  const bigReport = 'line '.repeat(12000);
  const diagEntries = [];
  for (let i = 0; i < 8; i++) {
    diagEntries.push({
      at: now - i * 1000,
      ok: false,
      mode: 'local',
      pluginVersion: '1.21.0',
      issueCount: 1,
      report: 'detail '.repeat(1500),
    });
  }
  const built = supportBundle.buildSupportBundle({
    now,
    maxBytes: 4096,
    maxReportBytes: 2048,
    config: { mode: 'local', profile: 'default' },
    healthEntries: [{ at: now, state: 'healthy', reasonCode: 'all-good', mode: 'local' }],
    syncEntries: [{ at: now, ok: true, providerId: 'acme', profile: 'default', scope: 'url', changed: false }],
    diagnosticsEntries: diagEntries,
    latestDiagnosticReport: bigReport,
  });

  assert.equal(built.ok, true);
  assert.equal(built.truncated, true);
  assert.ok(built.truncatedSections.includes('latestDiagnosticReport'));
  assert.ok(built.truncatedSections.includes('diagnosticsHistory'));
  assert.ok(built.bytes <= 4096);
  const parsed = JSON.parse(built.text);
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.diagnosticsHistory.summary.count, 8);
});

test('support bundle falls back cleanly on corrupted history files', () => {
  const dir = tempDir();
  try {
    const hFile = path.join(dir, 'health-history.json');
    const sFile = path.join(dir, 'sync-history.json');
    const dFile = path.join(dir, 'diagnostics-history.json');
    fs.writeFileSync(hFile, '{corrupt json');
    fs.writeFileSync(sFile, '{corrupt json');
    fs.writeFileSync(dFile, JSON.stringify({ version: 99, entries: 'nope' }));

    const built = supportBundle.buildSupportBundle({
      config: { mode: 'local', profile: 'default' },
      healthHistoryOptions: { historyFile: hFile },
      syncHistoryOptions: { historyFile: sFile },
      diagnosticsHistoryOptions: { historyFile: dFile },
    });
    assert.equal(built.ok, true);
    const parsed = JSON.parse(built.text);
    assert.equal(parsed.healthHistory.summary.count, 0);
    assert.equal(parsed.syncHistory.summary.count, 0);
    assert.equal(parsed.diagnosticsHistory.summary.count, 0);
    assert.equal(parsed.latestDiagnosticReport, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('worker exportSupportBundle returns redacted parseable JSON without credentials', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const dataDir = path.join(dir, 'data');
  const settings = path.join(dataDir, 'settings.json');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(settings, JSON.stringify({ mode: 'local', profile: 'work' }));
  healthHistory.recordHealth({
    at: Date.now() - 2000,
    state: 'degraded',
    reasonCode: 'provider-drift',
    mode: 'local',
    lastError: 'token=sk-leaktest999999',
  }, { historyFile: path.join(dataDir, 'health-history.json') });
  syncHistory.recordSync({
    at: Date.now() - 1000,
    ok: true,
    providerId: 'acme',
    profile: 'work',
    scope: 'url',
    changed: false,
  }, { historyFile: path.join(dataDir, 'sync-history.json') });
  diagnosticsHistory.record({
    at: Date.now(),
    ok: true,
    mode: 'local',
    pluginVersion: '1.21.0',
    report: 'report Bearer sk-leaktest999999',
  }, { historyFile: path.join(dataDir, 'diagnostics-history.json') });

  const worker = spawnWorker({
    HOME: home,
    HERMES_HARNESS_SETTINGS: settings,
    HERMES_HARNESS_DATA_DIR: dataDir,
  });
  try {
    const res = await worker.call('exportSupportBundle', {});
    assert.equal(res.result.ok, true);
    assert.match(res.result.filename, /^hermes-harness-support-\d{8}-\d{6}\.json$/);
    assert.ok(!res.result.text.includes('sk-leaktest999999'));
    const parsed = JSON.parse(res.result.text);
    assert.equal(parsed.schemaVersion, 1);
    assert.equal(parsed.config.profile, 'work');
    assert.equal(parsed.healthHistory.summary.count, 1);
    assert.equal(parsed.syncHistory.summary.count, 1);
    assert.equal(parsed.diagnosticsHistory.summary.count, 1);
  } finally {
    worker.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
