'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const config = require('../node/config.cjs');
const transfer = require('../node/config-transfer.cjs');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-config-transfer-'));
}

function payloadOf(configValue) {
  return JSON.stringify({
    schemaVersion: 1,
    exportedAt: '2026-12-24T08:00:00.000Z',
    generator: 'hermes-harness',
    config: configValue,
  });
}

test('config export emits a versioned non-secret file and never carries HTTP risk approval', () => {
  const when = new Date(2026, 11, 24, 8, 9, 10);
  const exported = transfer.exportConfig({
    mode: 'http', profile: 'work', baseUrl: 'http://bridge.example:8642',
    allowInsecureHttp: true, cindyProviderId: 'acme', syncScope: 'full',
    apiToken: 'token-must-not-leak', token: 'another-secret',
    sshIdentityFile: '/tmp/id_example', customSecret: 'leak',
  }, { now: when });
  assert.equal(exported.ok, true);
  assert.equal(exported.filename, 'hermes-harness-config-20261224-080910.json');
  assert.equal(exported.schemaVersion, 1);
  assert.ok(!exported.text.includes('token-must-not-leak'));
  assert.ok(!exported.text.includes('another-secret'));
  assert.ok(!exported.text.includes('customSecret'));
  assert.ok(!exported.text.includes('apiToken'));
  const parsed = JSON.parse(exported.text);
  assert.deepEqual(Object.keys(parsed), ['schemaVersion', 'exportedAt', 'generator', 'config']);
  assert.deepEqual(Object.keys(parsed.config).sort(), Object.keys(config.DEFAULTS).sort());
  assert.equal(parsed.config.allowInsecureHttp, false);
  assert.equal(parsed.config.mode, 'http');
  assert.equal(parsed.config.baseUrl, 'http://bridge.example:8642');
  assert.equal(parsed.config.profile, 'work');
  assert.equal(parsed.config.syncScope, 'full');
});

test('config import roundtrips local, SSH and HTTP non-secret fields', () => {
  const home = tempDir();
  fs.mkdirSync(path.join(home, '.hermes', 'profiles', 'work'), { recursive: true });
  fs.writeFileSync(path.join(home, '.hermes', 'profiles', 'work', 'config.yaml'), 'model: {}\n');
  const cases = [
    { mode: 'local', profile: 'work', hermesPath: '', cindyProviderId: 'acme', syncScope: 'url+models' },
    { mode: 'ssh', profile: 'work', sshHost: 'user@host.example', sshCwd: '/srv/app', sshPort: '2222', sshProfile: 'work', sshProxyJump: 'jump@bastion.example:2200', sshExtraArgs: '-4 -o ConnectTimeout=10' },
    { mode: 'http', profile: 'work', baseUrl: 'https://bridge.example:8642', allowInsecureHttp: false },
  ];
  for (const item of cases) {
    const exported = transfer.exportConfig(item, { now: 1800000000000 });
    const imported = transfer.previewImport(exported.text, { currentConfig: item, home });
    assert.equal(imported.ok, true, item.mode);
    assert.equal(imported.changedCount, 0, item.mode);
    assert.equal(imported.needsInsecureConfirmation, false, item.mode);
    assert.equal(imported.config.mode, item.mode);
    assert.equal(imported.config.profile, 'work');
    if (item.mode === 'ssh') {
      assert.equal(imported.config.sshHost, item.sshHost);
      assert.equal(imported.config.sshCwd, item.sshCwd);
      assert.equal(imported.config.sshPort, item.sshPort);
      assert.equal(imported.config.sshProfile, item.sshProfile);
      assert.equal(imported.config.sshProxyJump, item.sshProxyJump);
      assert.equal(imported.config.sshExtraArgs, item.sshExtraArgs);
    }
    if (item.mode === 'http') assert.equal(imported.config.baseUrl, item.baseUrl);
  }
  fs.rmSync(home, { recursive: true, force: true });
});

test('config import rejects malformed, unknown, unsupported and oversized files', () => {
  const dir = tempDir();
  const base = { schemaVersion: 1, exportedAt: '2026-12-24T08:00:00.000Z', generator: 'hermes-harness', config: { mode: 'local', profile: 'work' } };
  const badCases = [
    ['', 'invalid-config-file'],
    ['{broken', 'invalid-config-file'],
    [JSON.stringify([]), 'invalid-config-file'],
    [JSON.stringify({ schemaVersion: 1, config: {} , extra: true }), 'invalid-config-file'],
    [JSON.stringify({ config: {} }), 'invalid-config-file'],
    [JSON.stringify(Object.assign({}, base, { schemaVersion: 2 })), 'unsupported-config-version'],
    [JSON.stringify(Object.assign({}, base, { config: { mode: 'local', apiToken: 'secret' } })), 'invalid-config-file'],
    [JSON.stringify(Object.assign({}, base, { config: { mode: 'local', profile: 'bad name' } })), 'invalid-profile'],
    ['x'.repeat(transfer.MAX_BYTES + 1), 'config-file-too-large'],
  ];
  for (const [text, expected] of badCases) {
    const res = transfer.previewImport(text, { currentConfig: config.DEFAULTS, home: dir });
    assert.equal(res.ok, false, expected);
    assert.equal(res.error, expected);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('config import drops incompatible paths and warns about unavailable resources', () => {
  const home = tempDir();
  fs.mkdirSync(home, { recursive: true });
  const current = config.DEFAULTS;
  const relative = transfer.previewImport(payloadOf({
    mode: 'ssh', profile: 'work', sshHost: 'user@host.example', sshIdentityFile: 'keys/id_example', hermesPath: 'relative/hermes',
  }), { currentConfig: current, home });
  assert.equal(relative.ok, true);
  assert.equal(relative.config.sshIdentityFile, '');
  assert.equal(relative.config.hermesPath, '');
  assert.ok(relative.warnings.includes('ssh-identity-cleared'));
  assert.ok(relative.warnings.includes('hermes-path-cleared'));

  const missingHermes = path.join(home, 'missing-hermes-' + process.pid);
  const missingKey = path.join(home, 'missing-key-' + process.pid);
  const missing = transfer.previewImport(payloadOf({
    mode: 'local', profile: 'ghost', hermesPath: missingHermes, sshIdentityFile: missingKey,
  }), { currentConfig: current, home });
  assert.equal(missing.ok, true);
  assert.ok(missing.warnings.includes('hermes-path-unavailable'));
  assert.ok(missing.warnings.includes('ssh-identity-unavailable'));
  assert.ok(missing.warnings.includes('profile-config-missing'));
  assert.equal(missing.changed.some((c) => c.key === 'profile' && c.to === 'ghost'), true);

  // Creating the profile config removes the profile warning.
  fs.mkdirSync(path.join(home, '.hermes', 'profiles', 'ghost'), { recursive: true });
  fs.writeFileSync(path.join(home, '.hermes', 'profiles', 'ghost', 'config.yaml'), 'model: {}\n');
  const present = transfer.previewImport(payloadOf({ mode: 'local', profile: 'ghost' }), { currentConfig: current, home });
  assert.equal(present.ok, true);
  assert.ok(!present.warnings.includes('profile-config-missing'));
  fs.rmSync(home, { recursive: true, force: true });
});

test('plaintext HTTP import always requires risk confirmation and keeps the flag false', () => {
  const dir = tempDir();
  const text = payloadOf({ mode: 'http', profile: 'work', baseUrl: 'http://bridge.example:8642', allowInsecureHttp: true });
  const preview = transfer.previewImport(text, { currentConfig: config.DEFAULTS, home: dir });
  assert.equal(preview.ok, true);
  assert.equal(preview.config.allowInsecureHttp, false);
  assert.equal(preview.needsInsecureConfirmation, true);
  assert.ok(preview.warnings.includes('insecure-http-confirmation-required'));
  assert.ok(preview.changed.some((c) => c.key === 'mode' && c.to === 'http'));
  assert.ok(preview.changed.some((c) => c.key === 'baseUrl' && c.to === 'http://bridge.example:8642'));

  const https = transfer.previewImport(payloadOf({ mode: 'http', profile: 'work', baseUrl: 'https://bridge.example:8642' }), { currentConfig: config.DEFAULTS, home: dir });
  assert.equal(https.ok, true);
  assert.equal(https.needsInsecureConfirmation, false);
  assert.ok(!https.warnings.includes('insecure-http-confirmation-required'));
  fs.rmSync(dir, { recursive: true, force: true });
});
