'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const config = require('../node/config.cjs');
const paths = require('../node/paths.cjs');
const ssh = require('../node/ssh.cjs');
const { encodeModelId } = require('../node/model-catalog.cjs');
const remote = require('../node/remote-workspace.cjs');
const yamlSync = require('../node/yaml-sync.cjs');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-harness-test-'));
}

function writeExecutable(file, content) {
  if (process.platform === 'win32') {
    const jsFile = file + '.js';
    const cmdFile = file + '.cmd';
    const body = content.startsWith('#!') ? content.slice(content.indexOf('\n') + 1) : content;
    fs.writeFileSync(jsFile, body);
    fs.writeFileSync(cmdFile, '@echo off\r\n"' + process.execPath + '" "' + jsFile + '" %*\r\n');
    return cmdFile;
  }
  fs.writeFileSync(file, content, { mode: 0o755 });
  fs.chmodSync(file, 0o755);
  return file;
}

function isolateEnv(env) {
  const out = Object.assign({}, process.env, env);
  if (env && env.HOME && process.platform === 'win32') {
    if (!env.USERPROFILE) out.USERPROFILE = env.HOME;
    if (!env.APPDATA) out.APPDATA = path.join(env.HOME, 'AppData', 'Roaming');
    if (!env.LOCALAPPDATA) out.LOCALAPPDATA = path.join(env.HOME, 'AppData', 'Local');
  }
  return out;
}

function fakeHermes(file, logFile) {
  const script = `#!${process.execPath}
const fs = require('fs');
const readline = require('readline');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logFile)}, 'ARGV ' + JSON.stringify(args) + '\\n');
fs.appendFileSync(${JSON.stringify(logFile)}, 'ENV ' + JSON.stringify({ home: process.env.HERMES_HOME || '', cwd: process.cwd() }) + '\\n');
if (args.includes('--version')) { console.log('Hermes Agent v1.2.3'); process.exit(0); }
if (args.includes('--check')) { console.log('acp dependencies ok'); process.exit(0); }
if (args.includes('status')) { console.log('Gateway: ✓ running'); process.exit(0); }
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  fs.appendFileSync(${JSON.stringify(logFile)}, 'IN ' + line + '\\n');
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { agentCapabilities: {} } }));
  } else if (msg.method === 'session/new') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's1' } }));
  } else if (msg.method === 'session/prompt') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }));
  } else if (msg.id !== undefined) {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }));
  }
});
`;
  return writeExecutable(file, script);
}

function spawnWorker(env) {
  const child = spawn(process.execPath, [path.join(ROOT, 'node', 'worker.cjs')], {
    env: isolateEnv(env), stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buffer = '';
  let id = 0;
  const waiting = new Map();
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      const waiter = waiting.get(msg.id);
      if (waiter) { waiting.delete(msg.id); waiter(msg); }
    }
  });
  return {
    child,
    call(method, params) {
      return new Promise((resolve, reject) => {
        const reqId = ++id;
        const timer = setTimeout(() => { waiting.delete(reqId); reject(new Error('worker timeout')); }, 10000);
        waiting.set(reqId, (msg) => { clearTimeout(timer); resolve(msg); });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: reqId, method, params: params || {} }) + '\n');
      });
    },
    stop() { child.stdin.end(); child.kill(); },
  };
}

test('config defaults, environment fallback, validation and persistence', () => {
  const dir = tempDir();
  const file = path.join(dir, 'settings.json');
  const cfg = config.readConfig({ home: dir, settingsFile: file, env: {} });
  assert.deepEqual(cfg, config.DEFAULTS);
  assert.equal(cfg.sshHost, '');
  assert.equal(cfg.sshCwd, '');

  const fromEnv = config.readConfig({
    settingsFile: file,
    env: { HERMES_MODE: 'ssh', HERMES_PROFILE: 'work', HERMES_ACP_HOST: 'u@host', HERMES_REMOTE_CWD: '/srv', HERMES_BINARY: '/tmp/hermes' },
  });
  assert.equal(fromEnv.mode, 'ssh');
  assert.equal(fromEnv.profile, 'work');
  assert.equal(fromEnv.sshHost, 'u@host');
  assert.equal(fromEnv.sshCwd, '/srv');
  assert.equal(fromEnv.hermesPath, '/tmp/hermes');

  const bad = config.validateConfig({ mode: 'local', profile: 'bad profile', hermesPath: '', sshHost: 'root@host', sshCwd: '/root' });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'invalid-profile');
  assert.equal(config.validateConfig({ mode: 'weird' }).error, 'invalid-mode');
  // SSH target and cwd are optional for non-SSH modes; SSH mode requires a target.
  assert.equal(config.validateConfig({ mode: 'local', sshHost: '', sshCwd: '' }).ok, true);
  assert.equal(config.validateConfig({ mode: 'ssh', sshHost: '', sshCwd: '' }).error, 'invalid-sshHost');
  const sshDefaults = config.validateConfig({ mode: 'ssh', sshHost: 'user@host' });
  assert.equal(sshDefaults.ok, true);
  assert.equal(sshDefaults.config.sshCwd, '');
  assert.equal(config.DEFAULTS.syncScope, 'url');
  assert.equal(config.DEFAULTS.cindyProviderId, '');
  assert.equal(config.validateConfig({ mode: 'local', cindyProviderId: '' }).config.cindyProviderId, '');
  assert.equal(config.validateConfig({ mode: 'local', cindyProviderId: 'newapi' }).config.cindyProviderId, 'newapi');
  assert.equal(config.validateConfig({ mode: 'local', syncScope: 'url+models' }).config.syncScope, 'url+models');
  assert.equal(config.validateConfig({ mode: 'local', syncScope: 'full' }).ok, true);
  assert.equal(config.validateConfig({ mode: 'local', syncScope: 'other' }).error, 'invalid-syncScope');
  assert.equal(config.DEFAULTS.sshProfile, '');
  assert.equal(config.validateConfig({ mode: 'ssh', sshHost: 'u@h', sshProfile: 'work' }).config.sshProfile, 'work');
  assert.equal(config.validateConfig({ mode: 'ssh', sshHost: 'u@h', sshProfile: 'bad name' }).error, 'invalid-sshProfile');

  const good = config.validateConfig({ mode: 'local', profile: 'work', hermesPath: '', sshHost: 'root@10.1.1.55', sshCwd: '/root' });
  assert.equal(good.ok, true);
  config.writeConfig(good.config, { settingsFile: file });
  const loaded = config.readConfig({ settingsFile: file, env: {} });
  assert.equal(loaded.profile, 'work');
  // Saved settings win over legacy environment values.
  const overridden = config.readConfig({ settingsFile: file, env: { HERMES_PROFILE: 'other' } });
  assert.equal(overridden.profile, 'work');
});

test('findHermes honours configured path and auto search', () => {
  const dir = tempDir();
  const bin = writeExecutable(path.join(dir, 'hermes'), '#!/bin/sh\nexit 0\n');
  const missing = path.join(dir, 'missing');
  assert.equal(config.findHermes({ hermesPath: missing }, { home: dir, env: {} }).path, null);
  assert.equal(config.findHermes({ hermesPath: bin }, { home: dir, env: {} }).source, 'chosen');
  const autoBinRaw = path.join(dir, '.local', 'bin', 'hermes');
  fs.mkdirSync(path.dirname(autoBinRaw), { recursive: true });
  const autoBin = writeExecutable(autoBinRaw, '#!/bin/sh\nexit 0\n');
  const found = config.findHermes({ hermesPath: '' }, { home: dir, env: { PATH: '' } });
  assert.equal(found.path, autoBin);
  assert.equal(found.source, 'auto');
});

test('worker status and config read/write without reading Hermes .env', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const log = path.join(dir, 'hermes.log');
  const bin = fakeHermes(path.join(dir, 'hermes'), log);
  const settings = path.join(dir, 'settings.json');

  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings });
  try {
    const initial = await worker.call('getConfig');
    assert.equal(initial.result.mode, 'local');
    assert.equal(initial.result.profile, 'default');

    const invalid = await worker.call('setConfig', { mode: 'local', profile: 'bad name', hermesPath: '', sshHost: 'root@h', sshCwd: '/root', baseUrl: '', allowInsecureHttp: false });
    assert.equal(invalid.result.ok, false);
    assert.equal(invalid.result.error, 'invalid-profile');

    const saved = await worker.call('setConfig', {
      mode: 'local', profile: 'work', hermesPath: bin, sshHost: 'root@10.1.1.55', sshCwd: '/root', baseUrl: '', allowInsecureHttp: false,
    });
    assert.equal(saved.result.ok, true);
    assert.equal(JSON.parse(fs.readFileSync(settings, 'utf8')).profile, 'work');

    const badPath = await worker.call('setConfig', {
      mode: 'local', profile: 'work', hermesPath: path.join(dir, 'nope'), sshHost: 'root@10.1.1.55', sshCwd: '/root', baseUrl: '', allowInsecureHttp: false,
    });
    assert.equal(badPath.result.ok, false);
    assert.equal(badPath.result.error, 'hermes-path-not-executable');

    const status = await worker.call('status');
    assert.equal(status.result.ok, true);
    assert.equal(status.result.mode, 'local');
    assert.match(status.result.output, /v1\.2\.3/);
    assert.match(status.result.output, /acp dependencies ok/);

    // Local models are reported by Hermes' own session, never by reading .env files or calling /models here.
    const models = await worker.call('models');
    assert.deepEqual(models.result, []);
  } finally {
    worker.stop();
  }
});

test('worker status runs local checks in parallel, caches results and supports forced refresh', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const log = path.join(dir, 'status.log');
  const bin = path.join(dir, 'hermes-status');
  const script = `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
const started = Date.now();
const wait = args.includes('--version') ? 300 : 380;
setTimeout(() => {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, started, ended: Date.now() }) + '\\n');
  if (args.includes('--version')) console.log('Hermes Agent v1.2.3');
  else console.log('Hermes ACP check OK');
}, wait);
`;
  const binPath = writeExecutable(bin, script);
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({ mode: 'local', profile: 'cindy', hermesPath: binPath, sshHost: '', sshCwd: '' }, { settingsFile: settings });
  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings });
  try {
    const first = await worker.call('status');
    assert.equal(first.result.ok, true);
    assert.equal(first.result.cache.hit, false);
    assert.equal(first.result.cache.source, 'live');
    assert.equal(first.result.timings.versionMs >= 250, true);
    assert.equal(first.result.timings.acpCheckMs >= 300, true);
    assert.equal(first.result.timings.totalMs < first.result.timings.versionMs + first.result.timings.acpCheckMs - 100, true);
    let lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
    assert.equal(lines.length, 2);
    assert.equal(Math.abs(lines[0].started - lines[1].started) < 200, true);

    const secondStart = Date.now();
    const second = await worker.call('status');
    assert.equal(second.result.ok, true);
    assert.equal(second.result.cache.hit, true);
    assert.equal(second.result.cache.source, 'memory');
    assert.equal(second.result.cache.stale, false);
    assert.equal(second.result.cache.refreshing, false);
    assert.equal(Date.now() - secondStart < 500, true);
    lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
    assert.equal(lines.length, 2);

    const forced = await worker.call('status', { refresh: true });
    assert.equal(forced.result.ok, true);
    assert.equal(forced.result.cache.hit, false);
    assert.equal(forced.result.cache.source, 'live');
    lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
    assert.equal(lines.length, 4);
    const cacheFile = path.join(dir, 'status-cache.json');
    assert.equal(fs.existsSync(cacheFile), true);
  } finally {
    worker.stop();
  }
});

test('worker status times out slow Hermes CLI checks with a retryable error and reuses the failure cache', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const log = path.join(dir, 'slow-status.log');
  const bin = path.join(dir, 'hermes-slow');
  const script = `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, 'START ' + JSON.stringify(args) + '\\n');
setTimeout(() => { console.log('Hermes Agent v1.2.3'); process.exit(0); }, 3000);
`;
  const binPath = writeExecutable(bin, script);
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({ mode: 'local', profile: 'cindy', hermesPath: binPath, sshHost: '', sshCwd: '' }, { settingsFile: settings });
  const worker = spawnWorker({
    HOME: home, HERMES_HARNESS_SETTINGS: settings,
    HERMES_HARNESS_CLI_TIMEOUT_MS: '800', HERMES_HARNESS_ACP_CHECK_TIMEOUT_MS: '800',
  });
  try {
    const started = Date.now();
    const first = await worker.call('status');
    const elapsed = Date.now() - started;
    assert.equal(first.result.ok, false);
    assert.equal(first.result.errorCode, 'timeout');
    assert.equal(first.result.retryable, true);
    assert.match(first.result.error, /timed out/i);
    assert.equal(first.result.cache.hit, false);
    assert.ok(first.result.timings.versionMs >= 600 && first.result.timings.versionMs < 2000, String(first.result.timings.versionMs));
    assert.ok(first.result.timings.acpCheckMs >= 600 && first.result.timings.acpCheckMs < 2000, String(first.result.timings.acpCheckMs));
    assert.ok(elapsed < 2500, 'status timeout should be bounded, took ' + elapsed + 'ms');
    const lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
    assert.equal(lines.length, 2);

    const cached = await worker.call('status');
    assert.equal(cached.result.ok, false);
    assert.equal(cached.result.errorCode, 'timeout');
    assert.equal(cached.result.cache.hit, true);
    assert.equal(cached.result.cache.source, 'memory');
    assert.equal(fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length, 2);
  } finally {
    worker.stop();
  }
});

test('worker status coalesces concurrent live checks and reuses disk cache after restart', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const log = path.join(dir, 'concurrent-status.log');
  const bin = path.join(dir, 'hermes-concurrent');
  const script = `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, 'ARGV ' + JSON.stringify(args) + '\\n');
setTimeout(() => {
  if (args.includes('--version')) console.log('Hermes Agent v1.2.3');
  else console.log('Hermes ACP check OK');
}, 260);
`;
  const binPath = writeExecutable(bin, script);
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({ mode: 'local', profile: 'cindy', hermesPath: binPath, sshHost: '', sshCwd: '' }, { settingsFile: settings });
  const env = { HOME: home, HERMES_HARNESS_SETTINGS: settings };
  const firstWorker = spawnWorker(env);
  try {
    const results = await Promise.all([0, 1, 2, 3].map(() => firstWorker.call('status')));
    for (const item of results) {
      assert.equal(item.result.ok, true);
      assert.match(item.result.output, /v1\.2\.3/);
    }
    const lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
    assert.equal(lines.length, 2, 'concurrent status calls must share one pair of live CLI checks');
  } finally {
    firstWorker.stop();
  }
  const secondWorker = spawnWorker(env);
  try {
    const fromDisk = await secondWorker.call('status');
    assert.equal(fromDisk.result.ok, true);
    assert.equal(fromDisk.result.cache.hit, true);
    assert.equal(fromDisk.result.cache.source, 'disk');
    assert.equal(fromDisk.result.cache.stale, false);
    assert.equal(fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length, 2);
  } finally {
    secondWorker.stop();
  }
});

test('worker status detects a live Hermes update marker immediately and reports actionable diagnostics', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const hermesHome = path.join(dir, 'hermes-home');
  fs.mkdirSync(hermesHome, { recursive: true });
  fs.writeFileSync(path.join(hermesHome, 'config.yaml'), 'model: {}\n');
  fs.writeFileSync(path.join(hermesHome, '.hermes-update-in-progress'), String(process.pid) + '\n' + Math.floor(Date.now() / 1000) + '\n');
  const log = path.join(dir, 'update-status.log');
  const bin = path.join(dir, 'hermes-update');
  const script = `#!${process.execPath}\nconst fs = require('fs');\nfs.appendFileSync(${JSON.stringify(log)}, 'ran\\n');\nsetTimeout(() => console.log('Hermes Agent v1.2.3'), 3000);\n`;
  const binPath = writeExecutable(bin, script);
  const settings = path.join(dir, 'settings.json');
  const cfg = { mode: 'local', profile: 'default', hermesPath: binPath, sshHost: '', sshCwd: '' };
  config.writeConfig(cfg, { settingsFile: settings });
  const modelCache = require('../node/model-cache.cjs');
  modelCache.recordSuccess(cfg, [{ id: 'custom:demo:m1', name: 'm1' }], { modelCacheFile: path.join(dir, 'model-cache.json'), now: Date.now() });
  const worker = spawnWorker({ HOME: home, HERMES_HOME: hermesHome, HERMES_HARNESS_SETTINGS: settings });
  try {
    const started = Date.now();
    const status = await worker.call('status');
    assert.equal(Date.now() - started < 1500, true);
    assert.equal(status.result.ok, false);
    assert.equal(status.result.errorCode, 'hermes-update-in-progress');
    assert.equal(status.result.retryable, true);
    assert.equal(status.result.updateLock.active, true);
    assert.equal(fs.existsSync(log), false, 'status should not spawn hermes while update marker is active');

    const diag = await worker.call('runDiagnostics', {});
    assert.equal(diag.result.ok, false);
    assert.equal(diag.result.error, 'hermes-update-in-progress');
    assert.equal(diag.result.structuredError.code, 'hermes-update-in-progress');
    assert.equal(diag.result.structuredError.retryable, true);
    assert.equal(diag.result.structuredError.suggestion, 'hermes-update');
    assert.equal(diag.result.suggestions.some((s) => s.code === 'hermes-update'), true);
    assert.match(diag.result.report, /updateLock: active/);
    assert.match(diag.result.report, /timings: version=0ms acpCheck=0ms total=\d+ms/);

    const test = await worker.call('testConfig', { config: cfg });
    assert.equal(test.result.ok, false);
    assert.equal(test.result.error, 'hermes-update-in-progress');
    assert.equal(test.result.structuredError.code, 'hermes-update-in-progress');
    assert.equal(test.result.structuredError.suggestion, 'hermes-update');
  } finally {
    worker.stop();
  }
});

test('worker discovers local setup and recommends an existing profile without running Hermes', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const hermesHome = path.join(dir, 'hermes-home');
  const profileDir = path.join(hermesHome, 'profiles', 'cindy');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.writeFileSync(path.join(profileDir, 'config.yaml'), 'model:\n  provider: newapi\n');
  const log = path.join(dir, 'discover.log');
  const bin = fakeHermes(path.join(dir, 'hermes-discover'), log);
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({ mode: 'local', profile: 'cindy', hermesPath: bin, sshHost: '', sshCwd: '' }, { settingsFile: settings });
  const worker = spawnWorker({ HOME: home, HERMES_HOME: hermesHome, HERMES_HARNESS_SETTINGS: settings });
  try {
    const discovered = await worker.call('discoverSetup', { config: { mode: 'local', profile: 'cindy', hermesPath: bin } });
    assert.equal(discovered.result.ok, true);
    assert.equal(discovered.result.ready, true);
    assert.equal(discovered.result.recommended.mode, 'local');
    assert.equal(discovered.result.recommended.profile, 'cindy');
    assert.equal(discovered.result.recommended.hermesPath, bin);
    assert.equal(discovered.result.hermes.found, true);
    assert.equal(discovered.result.hermesProvider, 'newapi');
    assert.match(discovered.result.configPath.replace(/\\/g, '/'), /profiles\/cindy\/config\.yaml$/);
    assert.equal(discovered.result.profiles.some((p) => p.id === 'cindy' && p.exists), true);
    assert.equal(fs.existsSync(log), false, 'discovery should not spawn Hermes');
  } finally {
    worker.stop();
  }
});

test('worker testConfig validates the connection and model discoverability before saving', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const hermesHome = path.join(dir, 'hermes-home');
  fs.mkdirSync(hermesHome, { recursive: true });
  fs.writeFileSync(path.join(hermesHome, 'config.yaml'), 'model: {}\n');
  const log = path.join(dir, 'test-config.log');
  const bin = fakeHermes(path.join(dir, 'hermes-testcfg'), log);
  const settings = path.join(dir, 'settings.json');
  const cfg = { mode: 'local', profile: 'default', hermesPath: bin, sshHost: '', sshCwd: '' };
  config.writeConfig(cfg, { settingsFile: settings });
  const modelCache = require('../node/model-cache.cjs');
  modelCache.recordSuccess(cfg, [{ id: 'custom:demo:m1', name: 'm1' }], { modelCacheFile: path.join(dir, 'model-cache.json'), now: Date.now() });
  const worker = spawnWorker({ HOME: home, HERMES_HOME: hermesHome, HERMES_HARNESS_SETTINGS: settings });
  try {
    const result = await worker.call('testConfig', { config: cfg });
    assert.equal(result.result.ok, true);
    assert.equal(result.result.checks.some((c) => c.id === 'acp' && c.ok), true);
    assert.equal(result.result.checks.some((c) => c.id === 'modelDiscovery' && c.ok && /1 models/.test(c.value)), true);
    assert.ok(result.result.timings && result.result.timings.totalMs >= 0);

    const invalid = await worker.call('testConfig', { config: { mode: 'local', profile: 'bad name' } });
    assert.equal(invalid.result.ok, false);
    assert.equal(invalid.result.structuredError.code, 'invalid-profile');
    assert.equal(invalid.result.suggestions.some((s) => s.code === 'fix-config'), true);
  } finally {
    worker.stop();
  }
});

test('worker connection health aggregates components and reflects update-lock degradation', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const hermesHome = path.join(dir, 'hermes-home');
  fs.mkdirSync(hermesHome, { recursive: true });
  fs.writeFileSync(path.join(hermesHome, 'config.yaml'), 'model: {}\n');
  const log = path.join(dir, 'health.log');
  const bin = fakeHermes(path.join(dir, 'hermes-health'), log);
  const settings = path.join(dir, 'settings.json');
  const cfg = { mode: 'local', profile: 'default', hermesPath: bin, sshHost: '', sshCwd: '' };
  config.writeConfig(cfg, { settingsFile: settings });
  const modelCache = require('../node/model-cache.cjs');
  modelCache.recordSuccess(cfg, [{ id: 'custom:demo:m1', name: 'm1' }], { modelCacheFile: path.join(dir, 'model-cache.json'), now: Date.now() });
  const worker = spawnWorker({ HOME: home, HERMES_HOME: hermesHome, HERMES_HARNESS_SETTINGS: settings });
  try {
    const healthy = await worker.call('connectionHealth', { config: cfg });
    assert.equal(healthy.result.ok, true);
    assert.equal(healthy.result.state, 'healthy');
    assert.equal(healthy.result.reasonCode, 'all-good');
    assert.equal(healthy.result.components.hermes.state, 'healthy');
    assert.equal(healthy.result.components.profile.state, 'healthy');
    assert.equal(healthy.result.components.gateway.state, 'healthy');
    assert.equal(healthy.result.components.gateway.probeState, 'running');
    assert.equal(healthy.result.components.modelCache.state, 'healthy');
    assert.equal(healthy.result.components.updateLock.active, false);
    assert.ok(healthy.result.lastSuccessAt > 0);
    assert.ok(healthy.result.nextRefreshAt > 0);

    fs.writeFileSync(path.join(hermesHome, '.hermes-update-in-progress'), String(process.pid) + '\n' + Math.floor(Date.now() / 1000) + '\n');
    const blocked = await worker.call('connectionHealth', { config: cfg, refresh: true });
    assert.equal(blocked.result.ok, true);
    assert.equal(blocked.result.state, 'blocked');
    assert.equal(blocked.result.reasonCode, 'update-in-progress');
    assert.equal(blocked.result.components.hermes.state, 'blocked');
    assert.equal(blocked.result.components.hermes.errorCode, 'hermes-update-in-progress');
    assert.equal(blocked.result.components.updateLock.state, 'blocked');
    assert.equal(blocked.result.components.updateLock.active, true);
    assert.deepEqual(blocked.result.actions, ['run-diagnostics']);
    assert.equal(blocked.result.lastError, 'hermes-update-in-progress');
  } finally {
    worker.stop();
  }
});

test('worker status classifies Hermes update lock text from CLI output', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'hermes-busy');
  const script = `#!${process.execPath}
const args = process.argv.slice(2);
console.error('Another Hermes update is already running (started 1m ago, process 12345)');
process.exit(args.includes('--version') ? 1 : 2);
`;
  const binPath = writeExecutable(bin, script);
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({ mode: 'local', profile: 'default', hermesPath: binPath, sshHost: '', sshCwd: '' }, { settingsFile: settings });
  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings });
  try {
    const status = await worker.call('status');
    assert.equal(status.result.ok, false);
    assert.equal(status.result.errorCode, 'hermes-update-in-progress');
    assert.equal(status.result.retryable, true);
    assert.equal(status.result.output, '');
  } finally {
    worker.stop();
  }
});

function runEntry(entry, env, inputs, onReady, args) {
  const child = spawn(process.execPath, [path.join(ROOT, entry), ...(args || [])], {
    env: isolateEnv(env), stdio: ['pipe', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  let buffer = '';
  const responses = [];
  const waiters = new Map();
  child.stderr.on('data', (d) => { err += d.toString(); });
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      if (!line.trim()) continue;
      out += line + '\n';
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id !== undefined && waiters.has(msg.id)) {
        const resolve = waiters.get(msg.id);
        waiters.delete(msg.id);
        resolve(msg);
      } else {
        responses.push(msg);
      }
    }
  });
  child.on('close', (code) => { if (onReady) onReady(null, code, err); });
  let id = 0;
  return {
    child,
    err: () => err,
    responses,
    send(obj) {
      const reqId = ++id;
      const payload = Object.assign({ jsonrpc: '2.0', id: reqId }, obj);
      const p = obj.id !== undefined || obj.method ? new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiters.delete(reqId); reject(new Error('entry timeout')); }, 8000);
        waiters.set(reqId, (m) => { clearTimeout(timer); resolve(m); });
      }) : null;
      child.stdin.write(JSON.stringify(payload) + '\n');
      return p;
    },
    waitResponse(matchFn, ms) {
      return new Promise((resolve, reject) => {
        const existing = responses.find(matchFn);
        if (existing) return resolve(existing);
        const timer = setTimeout(() => reject(new Error('no response')), ms || 8000);
        const check = setInterval(() => {
          const hit = responses.find(matchFn);
          if (hit) { clearTimeout(timer); clearInterval(check); resolve(hit); }
        }, 20);
      });
    },
  };
}

test('hermes-acp entry uses configured profile and trims MCP servers', async () => {
  const dir = tempDir();
  const log = path.join(dir, 'hermes.log');
  const bin = fakeHermes(path.join(dir, 'hermes'), log);
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({
    mode: 'local', profile: 'custom-profile', hermesPath: bin,
    sshHost: 'root@10.1.1.55', sshCwd: '/root',
  }, { settingsFile: settings });

  const entry = runEntry('hermes-acp.js', { HERMES_HARNESS_SETTINGS: settings }, []);
  try {
    const init = await entry.send({ method: 'initialize', params: { protocolVersion: 1 } });
    assert.equal(init.result.agentCapabilities.mcpCapabilities.http, true);

    const servers = Array.from({ length: 17 }, (_, i) => ({ name: 'cindy_' + i, type: 'http', url: 'http://127.0.0.1/' + i, headers: [] }));
    const created = await entry.send({ method: 'session/new', params: { cwd: '/tmp/project', mcpServers: servers } });
    assert.equal(created.result.sessionId, 's1');

    await entry.send({ method: 'session/set_mode', params: { sessionId: 's1', modeId: 'acceptEdits' } });

    const lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
    const argvLine = lines.find((l) => l.startsWith('ARGV '));
    assert.deepEqual(JSON.parse(argvLine.slice(5)), ['-p', 'custom-profile', 'acp']);
    const sessionLine = lines.find((l) => l.startsWith('IN ') && l.includes('"session/new"'));
    const sessionMsg = JSON.parse(sessionLine.slice(3));
    assert.equal(sessionMsg.params.cwd, '/tmp/project');
    assert.equal(sessionMsg.params.mcpServers.length, 16);
    const modeLine = lines.find((l) => l.startsWith('IN ') && l.includes('"session/set_mode"'));
    const modeMsg = JSON.parse(modeLine.slice(3));
    assert.equal(modeMsg.params.modeId, 'accept_edits');

    // Duplicate server names are removed before the 16-server limit is applied.
    const withDuplicate = servers.slice(0, 15).concat([
      { name: 'cindy_helper', type: 'http', url: 'http://127.0.0.1/h' },
      { name: 'cindy_helper', type: 'http', url: 'http://127.0.0.1/h2' },
    ]);
    await entry.send({ method: 'session/new', params: { cwd: '/tmp/project', mcpServers: withDuplicate } });
    const sessionLines = fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('IN ') && l.includes('"session/new"'));
    const deduped = JSON.parse(sessionLines[sessionLines.length - 1].slice(3)).params.mcpServers;
    assert.equal(deduped.length, 16);
    assert.equal(new Set(deduped.map((x) => x.name)).size, 16);
    assert.ok(deduped.some((x) => x.name === 'cindy_helper'));
  } finally {
    entry.child.stdin.end();
    entry.child.kill();
  }
});

test('hermes-acp entry in ssh mode rewrites cwd and clears MCP servers', { skip: process.platform === 'win32' }, async () => {
  const dir = tempDir();
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const log = path.join(dir, 'ssh.log');
  const fakeSsh = path.join(binDir, 'ssh');
  fakeHermes(fakeSsh, log);
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({
    mode: 'ssh', profile: 'cindy', hermesPath: '',
    sshHost: 'root@10.1.1.55', sshCwd: '/mnt/synology/project',
    sshPort: '2222', sshExtraArgs: '-4 -o ConnectTimeout=10',
  }, { settingsFile: settings });

  const entry = runEntry('hermes-acp.js', {
    HERMES_HARNESS_SETTINGS: settings,
    PATH: binDir + path.delimiter + process.env.PATH,
  }, []);
  try {
    const init = await entry.send({ method: 'initialize', params: { protocolVersion: 1 } });
    assert.equal(init.result.agentCapabilities.mcpCapabilities.http, true);
    const created = await entry.send({
      method: 'session/new',
      params: { cwd: '/Users/local/project', mcpServers: [{ name: 'x', type: 'http', url: 'http://127.0.0.1/' }] },
    });
    assert.equal(created.result.sessionId, 's1');

    const lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
    const argvLine = lines.find((l) => l.startsWith('ARGV '));
    const argv = JSON.parse(argvLine.slice(5));
    assert.equal(argv[argv.length - 1], 'hermes acp');
    assert.ok(argv.includes('root@10.1.1.55'));
    assert.equal(argv[argv.indexOf('-p') + 1], '2222');
    assert.ok(argv.includes('-4'));
    assert.equal(argv[argv.lastIndexOf('-o') + 1], 'ConnectTimeout=10');
    const sessionLine = lines.find((l) => l.startsWith('IN ') && l.includes('"session/new"'));
    const sessionMsg = JSON.parse(sessionLine.slice(3));
    assert.equal(sessionMsg.params.cwd, '/mnt/synology/project');
    assert.deepEqual(sessionMsg.params.mcpServers, []);
  } finally {
    entry.child.stdin.end();
    entry.child.kill();
  }
});

test('logic page relays settings requests and publishes harness state', async () => {
  const vm = require('node:vm');
  const calls = [];
  const hostCalls = [];
  let hostHandler = null;
  const posted = [];
  const putBodies = [];
  class FakeBroadcastChannel {
    constructor(name) { this.name = name; FakeBroadcastChannel.last = this; }
    postMessage(msg) { posted.push(msg); }
  }
  const context = {
    console,
    Date,
    JSON,
    setTimeout,
    clearTimeout,
    BroadcastChannel: FakeBroadcastChannel,
    cindy: {
      node: {
        async request(req) {
          calls.push(req);
          if (req.method === 'status') return { ok: true, result: { ok: true, output: 'Hermes Agent v1.2.3', mode: 'local' } };
          if (req.method === 'models') return { ok: true, result: [{ id: 'custom:demo:kimi-k3', name: 'kimi-k3' }] };
          if (req.method === 'modelCacheStatus') return { ok: true, result: { ok: true, source: 'local', kind: 'acp', hasCache: true, modelCount: 1, updatedAt: Date.now(), fresh: true, stale: false } };
          if (req.method === 'refreshModelCatalog') return { ok: true, result: { ok: true, models: [{ id: 'custom:demo:kimi-k3', name: 'kimi-k3' }], status: { ok: true, source: 'local', kind: 'acp', hasCache: true, modelCount: 1, fresh: true, stale: false } } };
          if (req.method === 'getConfig') return { ok: true, result: { mode: 'local', profile: 'cindy', hermesPath: '', sshHost: 'root@h', sshCwd: '/root', cindyProviderId: 'newapi' } };
          if (req.method === 'setConfig') return { ok: true, result: { ok: true, config: Object.assign({}, req.params) } };
          if (req.method === 'syncProvider') return { ok: true, result: { ok: true, changed: true, providerId: req.params.providerId, baseUrl: req.params.baseUrl } };
          if (req.method === 'syncFromCindy') return { ok: true, result: { ok: true, changed: true, source: 'cindy', providerId: 'newapi', baseUrl: 'http://10.1.1.22:3000/v1' } };
          if (req.method === 'syncPreview') return { ok: true, result: { ok: true, changed: true, providerId: req.params.providerId, scope: req.params.syncScope, baseUrl: 'http://10.1.1.22:3000/v1', changes: [{ kind: 'baseUrl', path: 'providers.newapi.base_url', from: 'old', to: 'http://10.1.1.22:3000/v1' }], models: null, warnings: [] } };
          if (req.method === 'listProfiles') return { ok: true, result: { ok: true, profiles: [{ id: 'default', exists: true }, { id: 'work', exists: true }] } };
          if (req.method === 'listCindyProviders') return { ok: true, result: { ok: true, providers: [{ id: 'newapi', name: 'Locl-API', baseUrl: 'http://10.1.1.22:3000/v1', runtimeKeys: ['pi'], modelCount: 19 }, { id: 'other', name: 'Other', baseUrl: 'http://other/v1', runtimeKeys: ['pi'], modelCount: 2 }] } };
          if (req.method === 'syncHistory') return { ok: true, result: { ok: true, entries: [{ at: 1797488000000, ok: true, providerId: 'newapi', scope: 'url', changed: true, changesCount: 1 }] } };
          if (req.method === 'clearSyncHistory') return { ok: true, result: { ok: true, entries: [] } };
          if (req.method === 'listBackups') return { ok: true, result: { ok: true, profile: req.params.profile || 'cindy', backups: [{ name: '20261217-150000-000-abcdef.yaml', size: 120, createdAt: 1797488000000 }] } };
          if (req.method === 'restoreBackup') return { ok: true, result: { ok: true, restored: req.params.name, profile: req.params.profile || 'cindy', safetyBackup: '20261217-150001-000-abcdef.yaml' } };
          if (req.method === 'diagnosticsHistory') return { ok: true, result: { ok: true, entries: [{ at: 1797488000000, ok: false, mode: 'local', error: 'invalid-profile' }] } };
          if (req.method === 'clearDiagnosticsHistory') return { ok: true, result: { ok: true, entries: [] } };
          if (req.method === 'probeEnvironment') return { ok: true, result: { ok: true, mode: 'local', version: 'v1.2.3', checks: [{ id: 'hermes', ok: true, value: 'v1.2.3' }], remoteWorkspace: { supported: true } } };
          if (req.method === 'runDiagnostics') return { ok: true, result: { ok: true, mode: 'local', pluginVersion: '1.14.0', checks: [{ id: 'mcp', ok: true, value: 'dedupe + max 16' }], report: 'Hermes Harness diagnostics\nmode: local\n' } };
          return { ok: false, message: 'unknown' };
        },
      },
      onHostMessage(fn) { hostHandler = fn; },
      async send() {},
      host: {
        async call(server, tool, args) {
          hostCalls.push({ server, tool, args });
          return { content: [{ type: 'text', text: JSON.stringify({ runtimes: { pi: { baseUrl: 'http://10.1.1.22:3000/v1' } } }) }] };
        },
      },
    },
    async fetch(url, opts) {
      if (url === '/harnesses' && opts && opts.method === 'PUT') {
        putBodies.push(JSON.parse(opts.body));
        return { ok: true, status: 200, async text() { return ''; } };
      }
      return { ok: true, status: 200, async text() { return ''; } };
    },
  };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8'), context, { filename: 'main.js' });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(putBodies.length >= 1);
  assert.equal(putBodies[0].harnesses[0].id, 'hermes');
  assert.equal(putBodies[0].harnesses[0].available, true);
  assert.equal(putBodies[0].harnesses[0].version, '1.2.3');
  assert.equal(putBodies[0].harnesses[0].models.length, 1);
  assert.ok(calls.some((c) => c.method === 'syncFromCindy'));
  assert.equal(putBodies[0].harnesses[0].remoteWorkspace, true);

  const channel = FakeBroadcastChannel.last;
  assert.ok(channel);
  await channel.onmessage({ data: { type: 'config-get', reqId: 'a' } });
  const got = posted.find((m) => m.reqId === 'a');
  assert.equal(got.ok, true);
  assert.equal(got.config.profile, 'cindy');

  await channel.onmessage({ data: { type: 'config-save', reqId: 'b', config: { mode: 'local', profile: 'work', hermesPath: '', sshHost: 'root@h', sshCwd: '/root' } } });
  const saved = posted.find((m) => m.reqId === 'b');
  assert.equal(saved.ok, true);
  assert.equal(saved.config.profile, 'work');
  assert.equal(saved.publish.available, true);
  assert.ok(putBodies.length >= 2);

  await channel.onmessage({ data: { type: 'sync-preview', reqId: 'preview-1', providerId: 'newapi', syncScope: 'url+models' } });
  const preview = posted.find((m) => m.reqId === 'preview-1');
  assert.equal(preview.ok, true);
  assert.equal(preview.preview.changed, true);
  assert.equal(preview.preview.scope, 'url+models');
  assert.equal(preview.preview.changes[0].kind, 'baseUrl');

  await channel.onmessage({ data: { type: 'sync-preview', reqId: 'preview-auto', providerId: '', profile: 'work', syncScope: 'url' } });
  const autoPreview = posted.find((m) => m.reqId === 'preview-auto');
  assert.equal(autoPreview.ok, true);
  assert.ok(calls.some((c) => c.method === 'syncPreview' && c.params && c.params.providerId === '' && c.params.profile === 'work' && c.params.syncScope === 'url'));

  await channel.onmessage({ data: { type: 'model-cache-status', reqId: 'cache-1', config: { mode: 'local', profile: 'work' } } });
  const cacheRes = posted.find((m) => m.reqId === 'cache-1');
  assert.equal(cacheRes.ok, true);
  assert.equal(cacheRes.result.source, 'local');
  assert.ok(calls.some((c) => c.method === 'modelCacheStatus' && c.params && c.params.config && c.params.config.profile === 'work'));

  await channel.onmessage({ data: { type: 'refresh-model-catalog', reqId: 'refresh-models-1', config: { mode: 'local', profile: 'work' } } });
  const refreshModelsRes = posted.find((m) => m.reqId === 'refresh-models-1');
  assert.equal(refreshModelsRes.ok, true);
  assert.equal(refreshModelsRes.result.models[0].name, 'kimi-k3');
  assert.ok(calls.some((c) => c.method === 'refreshModelCatalog' && c.params && c.params.config && c.params.config.profile === 'work'));

  await channel.onmessage({ data: { type: 'sync-now', reqId: 'sync-now-1' } });
  const syncNowRes = posted.find((m) => m.reqId === 'sync-now-1');
  assert.equal(syncNowRes.ok, true);
  assert.equal(syncNowRes.sync.ok, true);
  assert.ok(calls.some((c) => c.method === 'syncFromCindy'));

  await channel.onmessage({ data: { type: 'sync-history', reqId: 'history-1' } });
  const historyRes = posted.find((m) => m.reqId === 'history-1');
  assert.equal(historyRes.ok, true);
  assert.equal(historyRes.result.entries.length, 1);

  await channel.onmessage({ data: { type: 'clear-sync-history', reqId: 'history-clear-1' } });
  const clearRes = posted.find((m) => m.reqId === 'history-clear-1');
  assert.equal(clearRes.ok, true);
  assert.deepEqual(clearRes.result.entries, []);

  await channel.onmessage({ data: { type: 'list-backups', reqId: 'backups-1', profile: 'work' } });
  const backupsRes = posted.find((m) => m.reqId === 'backups-1');
  assert.equal(backupsRes.ok, true);
  assert.equal(backupsRes.result.profile, 'work');
  assert.equal(backupsRes.result.backups.length, 1);

  await channel.onmessage({ data: { type: 'restore-backup', reqId: 'restore-1', name: '20261217-150000-000-abcdef.yaml', profile: 'work' } });
  const restoreRes = posted.find((m) => m.reqId === 'restore-1');
  assert.equal(restoreRes.ok, true);
  assert.equal(restoreRes.result.restored, '20261217-150000-000-abcdef.yaml');
  assert.ok(calls.some((c) => c.method === 'restoreBackup' && c.params.name === '20261217-150000-000-abcdef.yaml' && c.params.profile === 'work'));

  await channel.onmessage({ data: { type: 'profile-list', reqId: 'profiles-1' } });
  const profilesRes = posted.find((m) => m.reqId === 'profiles-1');
  assert.equal(profilesRes.ok, true);
  assert.equal(profilesRes.result.profiles[1].id, 'work');

  await channel.onmessage({ data: { type: 'provider-list', reqId: 'providers-1', profile: 'work' } });
  const providersRes = posted.find((m) => m.reqId === 'providers-1');
  assert.equal(providersRes.ok, true);
  assert.equal(providersRes.result.providers.length, 2);
  assert.equal(providersRes.result.providers[0].id, 'newapi');
  assert.ok(calls.some((c) => c.method === 'listCindyProviders' && c.params && c.params.profile === 'work'));

  await channel.onmessage({ data: { type: 'diagnostics-history', reqId: 'diag-history-1' } });
  const diagHistoryRes = posted.find((m) => m.reqId === 'diag-history-1');
  assert.equal(diagHistoryRes.ok, true);
  assert.equal(diagHistoryRes.result.entries.length, 1);

  await channel.onmessage({ data: { type: 'clear-diagnostics-history', reqId: 'diag-history-clear-1' } });
  const diagClearRes = posted.find((m) => m.reqId === 'diag-history-clear-1');
  assert.equal(diagClearRes.ok, true);
  assert.deepEqual(diagClearRes.result.entries, []);

  await channel.onmessage({ data: { type: 'env-probe', reqId: 'probe-1', config: { mode: 'local' } } });
  const probeRes = posted.find((m) => m.reqId === 'probe-1');
  assert.equal(probeRes.ok, true);
  assert.equal(probeRes.probe.mode, 'local');
  assert.equal(probeRes.probe.checks[0].id, 'hermes');

  await channel.onmessage({ data: { type: 'run-diagnostics', reqId: 'diag-1', config: { mode: 'local' } } });
  const diagRes = posted.find((m) => m.reqId === 'diag-1');
  assert.equal(diagRes.ok, true);
  assert.equal(diagRes.diagnostics.ok, true);
  assert.match(diagRes.diagnostics.report, /Hermes Harness diagnostics/);
});

test('config validates HTTP API base URL and plaintext HTTP confirmation', () => {
  const base = { mode: 'http', profile: 'cindy', hermesPath: '', sshHost: 'root@h', sshCwd: '/root', allowInsecureHttp: false };
  const badEmpty = config.validateConfig(Object.assign({}, base, { baseUrl: '' }));
  assert.equal(badEmpty.ok, false);
  assert.equal(badEmpty.error, 'invalid-baseUrl');
  const badScheme = config.validateConfig(Object.assign({}, base, { baseUrl: 'ftp://example.com' }));
  assert.equal(badScheme.error, 'invalid-baseUrl');
  const plainUnconfirmed = config.validateConfig(Object.assign({}, base, { baseUrl: 'http://10.1.1.55:8642' }));
  assert.equal(plainUnconfirmed.ok, false);
  assert.equal(plainUnconfirmed.error, 'insecure-http-unconfirmed');
  const plainConfirmed = config.validateConfig(Object.assign({}, base, { baseUrl: 'http://10.1.1.55:8642', allowInsecureHttp: true }));
  assert.equal(plainConfirmed.ok, true);
  const https = config.validateConfig(Object.assign({}, base, { baseUrl: 'https://m.7mars.com/p/work/' }));
  assert.equal(https.ok, true);
  assert.equal(https.config.baseUrl, 'https://m.7mars.com/p/work');
  assert.equal(https.config.allowInsecureHttp, false);
});

test('HTTP API mode: worker bridge and ACP adapter translate the full turn', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const settings = path.join(dir, 'settings.json');
  const runtime = path.join(dir, 'runtime.json');
  const remoteLog = [];
  let modelOptionsFailuresLeft = 2;
  let forceModelOptionsError = false;
  let pendingStreamRes = null;
  let approvalResolve = null;

  const remote = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      remoteLog.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
      if (req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', platform: 'hermes-agent', version: '1.2.3' }));
        return;
      }
      if (req.url === '/v1/capabilities') {
        if (req.headers.authorization !== 'Bearer remote-secret') { res.writeHead(401); res.end('{}'); return; }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'hermes.api_server.capabilities', platform: 'hermes-agent', runtime: { mode: 'server_agent', tool_execution: 'server' }, features: { chat_completions: true } }));
        return;
      }
      if (req.url === '/api/model/options') {
        if (req.headers.authorization !== 'Bearer remote-secret') { res.writeHead(401); res.end('{}'); return; }
        if (forceModelOptionsError || modelOptionsFailuresLeft > 0) {
          if (modelOptionsFailuresLeft > 0 && !forceModelOptionsError) modelOptionsFailuresLeft -= 1;
          res.writeHead(503, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'temporary unavailable' } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          model: 'deepseek-v4.1-flash',
          provider: 'newapi',
          providers: [{
            slug: 'newapi', name: 'newapi', is_current: true,
            models: ['bge-m3', 'deepseek-v4.1-flash', 'kimi-k3'],
            capabilities: { 'kimi-k3': { reasoning_efforts: ['low', 'high'] } },
          }],
        }));
        return;
      }
      if (req.url === '/api/sessions' && req.method === 'POST') {
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'hermes.session', session: { id: 'remote-s1' } }));
        return;
      }
      if (req.url === '/api/sessions/remote-s1/fork' && req.method === 'POST') {
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'hermes.session', session: { id: 'remote-fork' } }));
        return;
      }
      if (req.url === '/api/sessions/remote-s1' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'hermes.session', session: { id: 'remote-s1', title: 'Demo session' } }));
        return;
      }
      if (req.url.startsWith('/api/sessions?') && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: [
          { id: 'remote-s1', title: 'Demo session', last_active: 1797500000 },
          { id: 'remote-fork', title: 'Branch session', last_active: 1797500001 },
        ], has_more: false }));
        return;
      }
      if (req.url.startsWith('/api/sessions/remote-s1/messages?') && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', session_id: 'remote-s1', data: [
          { id: 1, role: 'user', content: 'Earlier question' },
          { id: 2, role: 'assistant', content: 'Earlier answer', reasoning_content: 'Earlier thought', tool_calls: [{ id: 'call-old', name: 'terminal', arguments: '{"command":"pwd"}' }] },
          { id: 3, role: 'tool', tool_call_id: 'call-old', content: '/workspace' },
        ] }));
        return;
      }
      if (req.url === '/api/sessions/remote-s1/chat/stream' && req.method === 'POST') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        res.write('event: run.started\ndata: {"event":"run.started","run_id":"run1","session_id":"remote-s1"}\n\n');
        res.write('event: assistant.thought_delta\ndata: {"delta":"Plan: "}\n\n');
        res.write('event: assistant.delta\ndata: {"delta":"Hello"}\n\n');
        res.write('event: tool.started\ndata: {"tool_name":"terminal","preview":"ls -la","args":{"command":"ls -la"}}\n\n');
        res.write('event: tool.progress\ndata: {"tool_name":"terminal","progress":"running ls"}\n\n');
        res.write('event: tool.completed\ndata: {"tool_name":"terminal","is_error":false}\n\n');
        res.write('event: approval.request\ndata: {"event":"approval.request","run_id":"run1","request_id":"req1","command":"rm -rf /tmp/x","description":"danger","choices":["once","session","deny"]}\n\n');
        pendingStreamRes = res;
        return;
      }
      if (req.url === '/v1/runs/run1/approval' && req.method === 'POST') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'hermes.run.approval_response', run_id: 'run1' }));
        if (pendingStreamRes) {
          const stream = pendingStreamRes;
          pendingStreamRes = null;
          setTimeout(() => {
            stream.write('event: assistant.delta\ndata: {"delta":" world"}\n\n');
            stream.write('event: assistant.completed\ndata: {"content":"Hello world"}\n\n');
            stream.write('event: run.completed\ndata: {"event":"run.completed","run_id":"run1","completed":true}\n\n');
            stream.end();
          }, 20);
        }
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'not found' } }));
    });
  });
  await new Promise((resolve) => remote.listen(0, '127.0.0.1', resolve));
  const remoteUrl = 'http://127.0.0.1:' + remote.address().port;

  const settingsConfig = config.validateConfig({
    mode: 'http', profile: 'cindy', hermesPath: '', sshHost: 'root@h', sshCwd: '/root', baseUrl: remoteUrl, allowInsecureHttp: true,
  });
  assert.equal(settingsConfig.ok, true);
  config.writeConfig(settingsConfig.config, { settingsFile: settings });

  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings, HERMES_HARNESS_RUNTIME: runtime });
  let entry = null;
  try {
    const cfgRes = await worker.call('http/configure', { token: 'remote-secret' });
    assert.equal(cfgRes.result.ok, true);
    assert.equal(cfgRes.result.active, true);
    const rt = JSON.parse(fs.readFileSync(runtime, 'utf8'));
    assert.ok(rt.port > 0 && rt.token.length > 10);

    const status = await worker.call('status');
    assert.equal(status.result.ok, true);
    assert.equal(status.result.mode, 'http');
    assert.match(status.result.output, /v1\.2\.3 HTTP API/);

    const probed = await worker.call('probeEnvironment', { config: {
      mode: 'http', profile: 'cindy', hermesPath: '', sshHost: '', sshCwd: '',
      baseUrl: remoteUrl, allowInsecureHttp: true,
    } });
    assert.equal(probed.result.ok, true);
    assert.equal(probed.result.mode, 'http');
    assert.equal(probed.result.version, '1.2.3');
    assert.equal(probed.result.modelCount, 2);
    assert.equal(probed.result.remoteWorkspace.supported, false);
    assert.equal(probed.result.remoteWorkspace.runtimeMode, 'server_agent');
    assert.deepEqual(probed.result.checks.map((c) => c.id), ['baseUrl', 'token', 'health', 'capabilities', 'models']);
    assert.ok(probed.result.checks.every((c) => c.ok));

    const diag = await worker.call('runDiagnostics', { config: {
      mode: 'http', profile: 'cindy', hermesPath: '', sshHost: '', sshCwd: '',
      baseUrl: remoteUrl, allowInsecureHttp: true,
    } });
    assert.equal(diag.result.mode, 'http');
    assert.equal(diag.result.pluginVersion, require('../ghost.json').version);
    assert.equal(diag.result.checks.find((c) => c.id === 'modelDiscovery').ok, true);
    assert.equal(diag.result.checks.find((c) => c.id === 'modelDiscovery').value, '2 models');
    assert.equal(diag.result.checks.find((c) => c.id === 'mcp').ok, true);
    assert.match(diag.result.report, /^Hermes Harness diagnostics\n/);
    assert.ok(!diag.result.report.includes('remote-secret'));

    const httpModels = await worker.call('models');
    assert.deepEqual(httpModels.result.map((m) => m.name), ['deepseek-v4.1-flash', 'kimi-k3']);
    assert.equal(httpModels.result[0].id, encodeModelId('newapi', 'deepseek-v4.1-flash'));
    assert.deepEqual(httpModels.result[1].efforts, ['low', 'high']);
    const httpCacheFile = path.join(dir, 'model-cache.json');
    const httpCacheRaw = fs.readFileSync(httpCacheFile, 'utf8');
    assert.ok(!httpCacheRaw.includes('remote-secret'));
    const httpCacheStatus = await worker.call('modelCacheStatus');
    assert.equal(httpCacheStatus.result.source, 'http');
    assert.equal(httpCacheStatus.result.kind, 'http');
    assert.equal(httpCacheStatus.result.hasCache, true);
    assert.equal(httpCacheStatus.result.fresh, true);
    assert.equal(httpCacheStatus.result.modelCount, 2);

    // Direct bridge check: token is attached upstream and local bridge token is required.
    const direct = await fetch('http://127.0.0.1:' + rt.port + '/health', { headers: { 'x-cindy-hermes-bridge': rt.token } });
    assert.equal(direct.status, 200);
    const forbidden = await fetch('http://127.0.0.1:' + rt.port + '/health');
    assert.equal(forbidden.status, 403);
    const deniedAdmin = await fetch('http://127.0.0.1:' + rt.port + '/admin', { headers: { 'x-cindy-hermes-bridge': rt.token } });
    assert.equal(deniedAdmin.status, 400);
    const deniedTraversal = await fetch('http://127.0.0.1:' + rt.port + '/api/%2e%2e/secret', { headers: { 'x-cindy-hermes-bridge': rt.token } });
    assert.equal(deniedTraversal.status, 400);

    // Spawn the ACP entry in HTTP mode.
    const child = spawn(process.execPath, [path.join(ROOT, 'hermes-acp.js')], {
      env: Object.assign({}, process.env, { HERMES_HARNESS_SETTINGS: settings, HERMES_HARNESS_RUNTIME: runtime }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdoutBuf = '';
    const messages = [];
    const pendingResponses = new Map();
    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString();
      let idx;
      while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, idx);
        stdoutBuf = stdoutBuf.slice(idx + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.method === 'session/request_permission') {
          messages.push(msg);
          child.stdin.write(JSON.stringify({
            jsonrpc: '2.0', id: msg.id,
            result: { outcome: { outcome: 'selected', optionId: 'allow_once' } },
          }) + '\n');
        } else if (msg.id !== undefined && pendingResponses.has(msg.id)) {
          const resolve = pendingResponses.get(msg.id);
          pendingResponses.delete(msg.id);
          resolve(msg);
        } else {
          messages.push(msg);
        }
      }
    });
    const pendingStderr = [];
    child.stderr.on('data', (d) => pendingStderr.push(d.toString()));
    let nextId = 0;
    const rpc = (method, params) => new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => { pendingResponses.delete(id); reject(new Error('rpc timeout: ' + method + ' stderr=' + pendingStderr.join(''))); }, 10000);
      pendingResponses.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
    entry = child;

    const init = await rpc('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(init.result.agentCapabilities.loadSession, true);
    assert.equal(init.result.agentCapabilities.promptCapabilities.image, true);
    assert.deepEqual(init.result.agentCapabilities.sessionCapabilities, { fork: {}, list: {}, resume: {} });
    const created = await rpc('session/new', { cwd: '/tmp', mcpServers: [] });
    assert.equal(created.result.sessionId, 'remote-s1');
    const modelOption = created.result.configOptions.find((o) => o.id === 'model');
    assert.ok(modelOption);
    assert.equal(modelOption.currentValue, encodeModelId('newapi', 'deepseek-v4.1-flash'));
    assert.deepEqual(modelOption.options.map((o) => o.value), [
      encodeModelId('newapi', 'deepseek-v4.1-flash'),
      encodeModelId('newapi', 'kimi-k3'),
    ]);
    assert.ok(created.result.configOptions.find((o) => o.id === 'reasoning_effort'));
    const switched = await rpc('session/set_config_option', {
      sessionId: 'remote-s1', configId: 'model', value: encodeModelId('newapi', 'kimi-k3'),
    });
    assert.equal(switched.result.configOptions.find((o) => o.id === 'model').currentValue, encodeModelId('newapi', 'kimi-k3'));
    const effortOption = switched.result.configOptions.find((o) => o.id === 'reasoning_effort');
    assert.deepEqual(effortOption.options.map((o) => o.value), ['default', 'low', 'high']);
    await rpc('session/set_config_option', {
      sessionId: 'remote-s1', configId: 'reasoning_effort', value: 'high',
    });
    const forked = await rpc('session/fork', { sessionId: 'remote-s1', cwd: '/tmp', mcpServers: [] });
    assert.equal(forked.result.sessionId, 'remote-fork');
    assert.equal(forked.result.configOptions.find((o) => o.id === 'model').currentValue, encodeModelId('newapi', 'kimi-k3'));
    assert.equal(forked.result.configOptions.find((o) => o.id === 'reasoning_effort').currentValue, 'high');
    const prompt = await rpc('session/prompt', {
      sessionId: 'remote-s1',
      prompt: [
        { type: 'text', text: 'run ls and approve' },
        { type: 'image', mimeType: 'image/png', data: 'aGVsbG8=' },
      ],
    });
    assert.equal(prompt.result.stopReason, 'end_turn');

    // Notifications observed by Cindy side.
    const updates = messages.filter((m) => m.method === 'session/update').map((m) => m.params);
    const deltas = updates.filter((u) => u.sessionUpdate === 'agent_message_chunk').map((u) => u.content.text).join('');
    assert.equal(deltas, 'Hello world');
    assert.ok(updates.some((u) => u.sessionUpdate === 'tool_call' && u.title.includes('terminal')));
    assert.ok(updates.some((u) => u.sessionUpdate === 'tool_call_update' && u.status === 'completed'));
    const thoughts = updates.filter((u) => u.sessionUpdate === 'agent_thought_chunk').map((u) => u.content.text).join('');
    assert.equal(thoughts, 'Plan: ');
    assert.ok(updates.some((u) => u.sessionUpdate === 'tool_call_update' && u.status === 'in_progress'
      && Array.isArray(u.content) && u.content[0] && u.content[0].content && u.content[0].content.text === 'running ls'));

    const beforeResume = messages.length;
    const resumed = await rpc('session/resume', { sessionId: 'remote-s1', cwd: '/tmp', mcpServers: [] });
    assert.equal(resumed.result.sessionId, 'remote-s1');
    const historyNotices = messages.slice(beforeResume).filter((m) => m.method === 'session/update').map((m) => m.params);
    assert.ok(historyNotices.some((u) => u.sessionUpdate === 'user_message_chunk' && u.content.text === 'Earlier question'));
    assert.ok(historyNotices.some((u) => u.sessionUpdate === 'agent_message_chunk' && u.content.text === 'Earlier answer'));
    assert.ok(historyNotices.some((u) => u.sessionUpdate === 'agent_thought_chunk' && u.content.text === 'Earlier thought'));
    assert.ok(historyNotices.some((u) => u.sessionUpdate === 'tool_call' && u.toolCallId === 'call-old' && u.kind === 'execute'));
    assert.ok(historyNotices.some((u) => u.sessionUpdate === 'tool_call_update' && u.toolCallId === 'call-old' && u.status === 'completed'));

    const listed = await rpc('session/list', {});
    assert.equal(listed.result.sessions.length, 2);
    assert.equal(listed.result.sessions[0].sessionId, 'remote-s1');
    assert.equal(listed.result.sessions[0].title, 'Demo session');
    assert.equal(listed.result.sessions[0].updatedAt, '1797500000');
    const approvalReq = messages.find((m) => m.method === 'session/request_permission');
    assert.ok(approvalReq);
    assert.equal(approvalReq.params.toolCall.rawInput.command, 'rm -rf /tmp/x');

    // Remote side got the bearer token and the approval choice, but never the local bridge token.
    assert.ok(remoteLog.every((r) => r.url === '/health' || r.auth === 'Bearer remote-secret'));
    const approvalPost = remoteLog.find((r) => r.url === '/v1/runs/run1/approval');
    assert.ok(approvalPost);
    assert.equal(JSON.parse(approvalPost.body).choice, 'once');
    assert.equal(JSON.parse(approvalPost.body).request_id, 'req1');
    assert.ok(remoteLog.some((r) => r.url === '/api/sessions' && JSON.parse(r.body).source === 'cindy'));
    const forkPost = remoteLog.find((r) => r.url === '/api/sessions/remote-s1/fork');
    assert.ok(forkPost);
    assert.equal(forkPost.auth, 'Bearer remote-secret');
    const chatPost = remoteLog.find((r) => r.url === '/api/sessions/remote-s1/chat/stream');
    assert.ok(chatPost);
    const chatBody = JSON.parse(chatPost.body);
    assert.equal(chatBody.provider, 'newapi');
    assert.equal(chatBody.model, 'kimi-k3');
    assert.deepEqual(chatBody.model_options, { reasoning: { enabled: true, effort: 'high' } });
    assert.ok(Array.isArray(chatBody.message));
    assert.ok(chatBody.message.some((p) => p.type === 'text' && p.text === 'run ls and approve'));
    assert.ok(chatBody.message.some((p) => p.type === 'image_url' && p.image_url.url === 'data:image/png;base64,aGVsbG8='));

    // A new HTTP ACP process falls back to the persisted model cache when /api/model/options fails.
    if (entry) { entry.stdin.end(); entry.kill(); entry = null; }
    forceModelOptionsError = true;
    const fallbackChild = spawn(process.execPath, [path.join(ROOT, 'hermes-acp.js')], {
      env: Object.assign({}, process.env, { HERMES_HARNESS_SETTINGS: settings, HERMES_HARNESS_RUNTIME: runtime }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    entry = fallbackChild;
    let fallbackBuf = '';
    const fallbackPending = new Map();
    fallbackChild.stdout.on('data', (chunk) => {
      fallbackBuf += chunk.toString();
      let idx;
      while ((idx = fallbackBuf.indexOf('\n')) >= 0) {
        const line = fallbackBuf.slice(0, idx);
        fallbackBuf = fallbackBuf.slice(idx + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.id !== undefined && fallbackPending.has(msg.id)) {
          const resolve = fallbackPending.get(msg.id);
          fallbackPending.delete(msg.id);
          resolve(msg);
        }
      }
    });
    let fallbackId = 0;
    const fallbackRpc = (method, params) => new Promise((resolve, reject) => {
      const id = ++fallbackId;
      const timer = setTimeout(() => { fallbackPending.delete(id); reject(new Error('fallback rpc timeout: ' + method)); }, 10000);
      fallbackPending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
      fallbackChild.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
    await fallbackRpc('initialize', { protocolVersion: 1 });
    const fallbackSession = await fallbackRpc('session/new', { cwd: '/tmp', mcpServers: [] });
    const fallbackModel = fallbackSession.result.configOptions.find((o) => o.id === 'model');
    assert.ok(fallbackModel, 'cached model catalog was not used by HTTP ACP');
    assert.equal(fallbackModel.options.length, 2);
    assert.ok(fallbackModel.options.some((o) => o.value === encodeModelId('newapi', 'kimi-k3')));
  } finally {
    if (entry) { entry.stdin.end(); entry.kill(); }
    worker.stop();
    remote.close();
  }
});

test('HTTP mode refuses to start or send tokens over unconfirmed plaintext HTTP', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const settings = path.join(dir, 'settings.json');
  const runtime = path.join(dir, 'runtime.json');
  config.writeConfig({
    mode: 'http', profile: 'cindy', hermesPath: '', sshHost: 'root@h', sshCwd: '/root',
    baseUrl: 'http://10.1.1.55:8642', allowInsecureHttp: false,
  }, { settingsFile: settings });
  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings, HERMES_HARNESS_RUNTIME: runtime });
  try {
    const cfg = await worker.call('http/configure', { token: 'should-not-be-used' });
    assert.equal(cfg.result.ok, false);
    assert.equal(cfg.result.error, 'insecure-http-unconfirmed');
    assert.equal(fs.existsSync(runtime), false);
    const status = await worker.call('status');
    assert.equal(status.result.ok, false);
    assert.match(status.result.error, /Plain HTTP/);
  } finally {
    worker.stop();
  }
});


test('remote workspace config patch and sandbox preparation', () => {
  const patched = remote.patchConfigForRemoteWorkspace('model:\n  default: x\nplatform_toolsets:\n  acp:\n    - hermes-acp\n  cli:\n    - hermes-cli\nplugins:\n  enabled: [google]\n');
  assert.match(patched, /^platform_toolsets:\n  acp: \[\]/m);
  assert.doesNotMatch(patched, /hermes-cli/);
  assert.doesNotMatch(patched, /^plugins:/m);
  assert.match(patched, /gateway:\n  standalone: true/);
  const withStandalone = remote.patchConfigForRemoteWorkspace('model:\n  default: demo\ngateway:\n  standalone: false\n  other: true\n');
  assert.match(withStandalone, /gateway:\n  standalone: true\n  other: true/);
  assert.doesNotMatch(withStandalone, /standalone: false/);

  const dir = tempDir();
  const homeDir = path.join(dir, 'home');
  const source = path.join(homeDir, '.hermes', 'profiles', 'work');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, 'config.yaml'), 'model:\n  default: demo\n');
  fs.writeFileSync(path.join(source, '.env'), 'DUMMY=1\n');
  const ws = remote.prepareRemoteWorkspace({ profile: 'work', homeDir });
  try {
    assert.ok(ws.home.startsWith(path.join(homeDir, '.hermes', 'profiles', 'cindy-remote-')));
    assert.ok(fs.statSync(ws.cwd).isDirectory());
    const scratchConfig = fs.readFileSync(path.join(ws.home, 'config.yaml'), 'utf8');
    assert.match(scratchConfig, /platform_toolsets:\n  acp: \[\]/);
    assert.equal(fs.readlinkSync(path.join(ws.home, '.env')), path.join(source, '.env'));
    assert.equal(fs.existsSync(path.join(ws.home, 'plugins')), false);
  } finally {
    ws.cleanup();
  }
  assert.equal(fs.existsSync(ws.home), false);
  assert.equal(remote.isAllowedRemoteTool('mcp__cindy_exec__Bash', true), true);
  assert.equal(remote.isAllowedRemoteTool('read_file', true), false);
  assert.equal(remote.isAllowedRemoteTool('mcp__cindy_exec__Bash', false), false);
});

test('hermes-acp remote workspace uses isolated profile, empty cwd and keeps Cindy MCP servers', async () => {
  const dir = tempDir();
  const homeDir = path.join(dir, 'home');
  const profileDir = path.join(homeDir, '.hermes', 'profiles', 'work');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.writeFileSync(path.join(profileDir, 'config.yaml'), 'model:\n  default: demo\nplatform_toolsets:\n  acp: [hermes-acp]\n');
  fs.writeFileSync(path.join(profileDir, '.env'), 'DEMO=1\n');
  const log = path.join(dir, 'hermes.log');
  const bin = fakeHermes(path.join(dir, 'hermes'), log);
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({
    mode: 'local', profile: 'work', hermesPath: bin,
    sshHost: 'root@h', sshCwd: '/root', baseUrl: '', allowInsecureHttp: false,
  }, { settingsFile: settings });

  const entry = runEntry('hermes-acp.js', {
    HOME: homeDir, HERMES_HARNESS_SETTINGS: settings,
  }, [], null, ['--cindy-remote-workspace']);
  let scratchHome = '';
  try {
    const init = await entry.send({ method: 'initialize', params: { protocolVersion: 1 } });
    assert.equal(init.result.agentCapabilities.mcpCapabilities.http, true);
    const servers = Array.from({ length: 17 }, (_, i) => ({ name: 'cindy_' + i, type: 'http', url: 'http://127.0.0.1/' + i }));
    const created = await entry.send({ method: 'session/new', params: { cwd: '/remote/project/path', mcpServers: servers } });
    assert.equal(created.result.sessionId, 's1');
    await entry.send({ method: 'session/fork', params: { sessionId: 's1', cwd: '/other/path', mcpServers: servers.slice(0, 2) } });

    const lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
    const argvLine = lines.find((l) => l.startsWith('ARGV '));
    assert.deepEqual(JSON.parse(argvLine.slice(5)), ['acp']);
    const envLine = lines.find((l) => l.startsWith('ENV '));
    const envInfo = JSON.parse(envLine.slice(4));
    scratchHome = envInfo.home;
    assert.ok(scratchHome.startsWith(path.join(homeDir, '.hermes', 'profiles', 'cindy-remote-')));
    assert.ok(fs.realpathSync(envInfo.cwd).startsWith(fs.realpathSync(scratchHome)));
    assert.match(fs.readFileSync(path.join(scratchHome, 'config.yaml'), 'utf8'), /platform_toolsets:\n  acp: \[\]/);
    const sessionLine = lines.find((l) => l.startsWith('IN ') && l.includes('"session/new"'));
    const sessionMsg = JSON.parse(sessionLine.slice(3));
    assert.equal(sessionMsg.params.cwd, path.join(scratchHome, 'cwd'));
    assert.equal(sessionMsg.params.mcpServers.length, 16);
    const forkLine = lines.find((l) => l.startsWith('IN ') && l.includes('"session/fork"'));
    assert.ok(forkLine, 'session/fork was not forwarded');
    const forkMsg = JSON.parse(forkLine.slice(3));
    assert.equal(forkMsg.params.cwd, path.join(scratchHome, 'cwd'));
    assert.equal(forkMsg.params.mcpServers.length, 2);
  } finally {
    const exited = new Promise((resolve) => {
      if (entry.child.exitCode !== null || entry.child.signalCode !== null) { resolve(); return; }
      const timer = setTimeout(() => { try { entry.child.kill(); } catch { /* ignore */ } resolve(); }, 3000);
      entry.child.once('close', () => { clearTimeout(timer); resolve(); });
    });
    entry.child.stdin.end();
    await exited;
  }
  await new Promise((resolve) => setTimeout(resolve, 150));
  if (scratchHome) assert.equal(fs.existsSync(scratchHome), false);
});

test('hermes-acp refuses remote workspace for non-local modes', async () => {
  const dir = tempDir();
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({
    mode: 'http', profile: 'cindy', hermesPath: '', sshHost: 'root@h', sshCwd: '/root',
    baseUrl: 'https://example.test', allowInsecureHttp: false,
  }, { settingsFile: settings });
  const child = spawn(process.execPath, [path.join(ROOT, 'hermes-acp.js'), '--cindy-remote-workspace'], {
    env: Object.assign({}, process.env, { HERMES_HARNESS_SETTINGS: settings }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let err = '';
  child.stderr.on('data', (d) => { err += d.toString(); });
  const code = await new Promise((resolve) => child.on('close', resolve));
  assert.notEqual(code, 0);
  assert.match(err, /only supported in local or SSH Hermes mode/);
});


test('yaml sync updates provider and model base_url while preserving other config', () => {
  const src = [
    'model:',
    '  default: deepseek-v4.1-flash',
    '  provider: newapi',
    '  base_url: https://old.example/v1',
    '  api_mode: chat_completions',
    'providers:',
    '  newapi:',
    '    base_url: https://old.example/v1',
    '    api_mode: chat_completions',
    '    name: newapi',
    '  other:',
    '    base_url: http://other/v1',
    'voice:',
    '  voice_chat_mode: chained',
    '',
  ].join('\n');
  assert.equal(yamlSync.getScalar(src, ['model', 'base_url']), 'https://old.example/v1');
  let out = yamlSync.setScalar(src, ['providers', 'newapi', 'base_url'], 'http://10.1.1.22:3000/v1');
  out = yamlSync.setScalar(out, ['model', 'base_url'], 'http://10.1.1.22:3000/v1');
  assert.equal(yamlSync.getScalar(out, ['model', 'base_url']), 'http://10.1.1.22:3000/v1');
  assert.equal(yamlSync.getScalar(out, ['providers', 'newapi', 'base_url']), 'http://10.1.1.22:3000/v1');
  assert.equal(yamlSync.getScalar(out, ['providers', 'other', 'base_url']), 'http://other/v1');
  assert.match(out, /voice:\n  voice_chat_mode: chained/);
  assert.match(out, /api_mode: chat_completions/);
});

test('worker syncProvider writes Cindy baseUrl into the Hermes profile config', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const profileDir = path.join(home, '.hermes', 'profiles', 'work');
  fs.mkdirSync(profileDir, { recursive: true });
  const configFile = path.join(profileDir, 'config.yaml');
  fs.writeFileSync(configFile, [
    'model:',
    '  default: deepseek-v4.1-flash',
    '  provider: newapi',
    '  base_url: https://old.example/v1',
    '  key_env: HERMES_CUSTOM_NEWAPI_API_KEY',
    'providers:',
    '  newapi:',
    '    base_url: https://old.example/v1',
    '    name: newapi',
    'voice:',
    '  voice_chat_mode: chained',
    '',
  ].join('\n'));
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({
    mode: 'local', profile: 'work', hermesPath: '', sshHost: 'root@h', sshCwd: '/root',
    baseUrl: '', allowInsecureHttp: false, cindyProviderId: 'newapi',
  }, { settingsFile: settings });
  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings });
  try {
    const res = await worker.call('syncProvider', { providerId: 'newapi', baseUrl: 'http://10.1.1.22:3000/v1' });
    assert.equal(res.result.ok, true);
    assert.equal(res.result.changed, true);
    const text = fs.readFileSync(configFile, 'utf8');
    assert.equal(yamlSync.getScalar(text, ['model', 'base_url']), 'http://10.1.1.22:3000/v1');
    assert.equal(yamlSync.getScalar(text, ['providers', 'newapi', 'base_url']), 'http://10.1.1.22:3000/v1');
    assert.match(text, /voice:\n  voice_chat_mode: chained/);
    assert.match(text, /key_env: HERMES_CUSTOM_NEWAPI_API_KEY/);
    const again = await worker.call('syncProvider', { providerId: 'newapi', baseUrl: 'http://10.1.1.22:3000/v1' });
    assert.equal(again.result.ok, true);
    assert.equal(again.result.changed, false);
  } finally {
    worker.stop();
  }
});


test('worker syncFromCindy reads the Cindy custom_providers table read-only', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const cindyData = path.join(dir, 'CindyData');
  const ownerDir = path.join(cindyData, 'owners', 'owner-test');
  fs.mkdirSync(ownerDir, { recursive: true });
  const dbPath = path.join(cindyData, 'cindy-test.db');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE custom_providers (id text PRIMARY KEY NOT NULL, name text NOT NULL, runtimes text DEFAULT \'{}\' NOT NULL, sort_order integer DEFAULT 0 NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL, auth text)');
  db.prepare('INSERT INTO custom_providers (id,name,runtimes,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?)')
    .run('newapi', 'Locl-API', JSON.stringify({ pi: { baseUrl: 'http://10.1.1.22:3000/v1' } }), 0, 1, 1);
  db.close();

  const profileDir = path.join(home, '.hermes', 'profiles', 'work');
  fs.mkdirSync(profileDir, { recursive: true });
  const configFile = path.join(profileDir, 'config.yaml');
  fs.writeFileSync(configFile, 'model:\n  default: deepseek-v4.1-flash\n  provider: newapi\n  base_url: https://old.example/v1\nproviders:\n  newapi:\n    base_url: https://old.example/v1\n    name: newapi\n');
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({
    mode: 'local', profile: 'work', hermesPath: '', sshHost: 'root@h', sshCwd: '/root',
    baseUrl: '', allowInsecureHttp: false, cindyProviderId: 'newapi',
  }, { settingsFile: settings });
  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings, CINDY_DATA_DIR: cindyData });
  try {
    const res = await worker.call('syncFromCindy', {});
    assert.equal(res.result.ok, true);
    assert.equal(res.result.changed, true);
    assert.equal(res.result.providerId, 'newapi');
    assert.equal(res.result.baseUrl, 'http://10.1.1.22:3000/v1');
    const text = fs.readFileSync(configFile, 'utf8');
    assert.equal(yamlSync.getScalar(text, ['model', 'base_url']), 'http://10.1.1.22:3000/v1');
    assert.equal(yamlSync.getScalar(text, ['providers', 'newapi', 'base_url']), 'http://10.1.1.22:3000/v1');
    const missing = await worker.call('syncProvider', { providerId: 'none', baseUrl: 'not-a-url' });
    assert.equal(missing.result.ok, false);
  } finally {
    worker.stop();
  }
});


test('paths resolve platform settings/data directories and environment overrides', () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });

  const mac = paths.settingsFilePath({ home, platform: 'darwin', env: {} });
  assert.equal(mac, path.join(home, 'Library', 'Application Support', 'cindy-hermes', 'settings.json'));
  const linux = paths.settingsFilePath({ home, platform: 'linux', env: { XDG_DATA_HOME: path.join(dir, 'xdg') } });
  assert.equal(linux, path.join(dir, 'xdg', 'cindy-hermes', 'settings.json'));
  const win = paths.settingsFilePath({ home, platform: 'win32', env: { APPDATA: path.join(dir, 'appdata') } });
  assert.equal(win, path.join(dir, 'appdata', 'cindy-hermes', 'settings.json'));

  const explicit = paths.settingsFilePath({ home, platform: 'darwin', env: { HERMES_HARNESS_SETTINGS: path.join(dir, 's.json') } });
  assert.equal(explicit, path.join(dir, 's.json'));
  const dataDir = paths.settingsFilePath({ home, platform: 'darwin', env: { HERMES_HARNESS_DATA_DIR: path.join(dir, 'data') } });
  assert.equal(dataDir, path.join(dir, 'data', 'settings.json'));

  // Existing legacy ~/.local/share settings are reused when the platform path does not exist yet.
  const legacy = path.join(home, '.local', 'share', 'cindy-hermes', 'settings.json');
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.writeFileSync(legacy, '{}\n');
  assert.equal(paths.settingsFilePath({ home, platform: 'darwin', env: {} }), legacy);
  fs.mkdirSync(path.dirname(mac), { recursive: true });
  fs.writeFileSync(mac, '{}\n');
  assert.equal(paths.settingsFilePath({ home, platform: 'darwin', env: {} }), mac);

  assert.equal(paths.runtimeFilePath({ home, platform: 'darwin', env: {} }), path.join(path.dirname(mac), 'runtime.json'));
  assert.equal(paths.runtimeFilePath({ home, platform: 'darwin', env: { HERMES_HARNESS_RUNTIME: path.join(dir, 'rt.json') } }), path.join(dir, 'rt.json'));
});

test('paths resolve Hermes home, profile configs and executable candidates', () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  assert.equal(paths.hermesHome({ home, env: {} }), path.join(home, '.hermes'));
  assert.equal(paths.hermesHome({ home, env: { HERMES_HOME: path.join(dir, 'custom-hermes') } }), path.join(dir, 'custom-hermes'));
  assert.equal(paths.profileDir('default', { home, env: {} }), path.join(home, '.hermes'));
  assert.equal(paths.profileDir('work', { home, env: {} }), path.join(home, '.hermes', 'profiles', 'work'));
  assert.equal(paths.profileConfigPath('work', { home, env: {} }), path.join(home, '.hermes', 'profiles', 'work', 'config.yaml'));

  const macCandidates = paths.hermesExecutableCandidates({ home, platform: 'darwin', env: { PATH: '/usr/bin' } });
  assert.equal(macCandidates[0], path.join(home, '.local', 'bin', 'hermes'));
  if (process.platform !== 'win32') {
    assert.ok(macCandidates.includes('/opt/homebrew/bin/hermes'));
    assert.ok(macCandidates.includes('/usr/bin/hermes'));
  } else {
    assert.ok(macCandidates.some((p) => p.replace(/\\/g, '/').endsWith('/opt/homebrew/bin/hermes')));
    assert.ok(macCandidates.some((p) => p.replace(/\\/g, '/').endsWith('/usr/bin/hermes')));
  }
  const winCandidates = paths.hermesExecutableCandidates({ home, platform: 'win32', env: { LOCALAPPDATA: path.join(dir, 'local'), APPDATA: path.join(dir, 'roaming'), PATH: '' } });
  assert.ok(winCandidates.includes(path.join(dir, 'local', 'Programs', 'hermes', 'hermes.exe')));
  assert.ok(winCandidates.includes(path.join(dir, 'roaming', 'npm', 'hermes.cmd')));

  fs.mkdirSync(path.join(home, '.hermes', 'profiles', 'work'), { recursive: true });
  fs.writeFileSync(path.join(home, '.hermes', 'config.yaml'), 'model: {}\n');
  fs.writeFileSync(path.join(home, '.hermes', 'profiles', 'work', 'config.yaml'), 'model: {}\n');
  fs.mkdirSync(path.join(home, '.hermes', 'profiles', 'cindy'), { recursive: true });
  const profiles = paths.listHermesProfiles({ home, env: {} });
  assert.deepEqual(profiles, [
    { id: 'default', exists: true },
    { id: 'work', exists: true },
  ]);
});

test('paths resolve Cindy data dirs and non-empty database candidates newest first', () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const cindy = path.join(home, 'Library', 'Application Support', 'Cindy');
  const ownerDir = path.join(cindy, 'owners', 'owner-test');
  fs.mkdirSync(ownerDir, { recursive: true });
  const topDb = path.join(cindy, 'cindy-top.db');
  const oldDb = path.join(cindy, 'cindy-old.db');
  const ownerDb = path.join(ownerDir, 'cindy-owner.db');
  const emptyDb = path.join(cindy, 'cindy-empty.db');
  fs.writeFileSync(topDb, 'x');
  fs.writeFileSync(oldDb, 'x');
  fs.writeFileSync(ownerDb, 'x');
  fs.writeFileSync(emptyDb, '');
  const now = Date.now() / 1000;
  fs.utimesSync(oldDb, now - 100, now - 100);
  fs.utimesSync(ownerDb, now - 50, now - 50);
  fs.utimesSync(topDb, now, now);

  assert.deepEqual(paths.cindyDataDirs({ home, platform: 'darwin', env: {} }), [cindy]);
  const custom = paths.cindyDataDirs({ home, platform: 'linux', env: { CINDY_DATA_DIR: '/one:/two', XDG_CONFIG_HOME: '/cfg' } });
  assert.deepEqual(custom.map((p) => p.replace(/\\/g, '/')), ['/one', '/two']);
  const candidates = paths.cindyDbCandidates({ home, platform: 'darwin', env: {} });
  assert.deepEqual(candidates, [topDb, ownerDb, oldDb]);
  const roamingDir = path.join(dir, 'roaming');
  const localDir = path.join(dir, 'local');
  const winDirs = paths.cindyDataDirs({ home, platform: 'win32', env: { APPDATA: roamingDir, LOCALAPPDATA: localDir } });
  assert.deepEqual(winDirs, [path.join(roamingDir, 'Cindy'), path.join(localDir, 'Cindy')]);
  const isolatedWin = path.join(dir, 'isolated-cindy');
  const roamingCindy = path.join(roamingDir, 'Cindy');
  const localCindy = path.join(localDir, 'Cindy');
  fs.mkdirSync(isolatedWin, { recursive: true });
  fs.mkdirSync(roamingCindy, { recursive: true });
  fs.mkdirSync(localCindy, { recursive: true });
  const isolatedDb = path.join(isolatedWin, 'cindy-isolated.db');
  fs.writeFileSync(isolatedDb, 'x');
  fs.writeFileSync(path.join(roamingCindy, 'cindy-roaming.db'), 'x');
  fs.writeFileSync(path.join(localCindy, 'cindy-local.db'), 'x');
  const winEnv = { APPDATA: roamingDir, LOCALAPPDATA: localDir, CINDY_DATA_DIR: isolatedWin };
  assert.deepEqual(paths.cindyDataDirs({ home, platform: 'win32', env: winEnv }), [isolatedWin]);
  assert.deepEqual(paths.cindyDbCandidates({ home, platform: 'win32', env: winEnv }), [isolatedDb]);
});

test('worker reports missing SSH target clearly when SSH host is empty', async () => {
  const dir = tempDir();
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({ mode: 'ssh', profile: 'cindy', sshHost: '', sshCwd: '' }, { settingsFile: settings });
  const worker = spawnWorker({ HOME: dir, HERMES_HARNESS_SETTINGS: settings });
  try {
    const status = await worker.call('status');
    assert.equal(status.result.ok, false);
    assert.match(status.result.error, /SSH target is not configured/);
  } finally {
    worker.stop();
  }
});


test('logic page serializes sync and exposes structured sync diagnostics', async () => {
  const vm = require('node:vm');
  let hostHandler = null;
  const posted = [];
  const sent = [];
  const putBodies = [];
  let syncCalls = 0;
  let statusCalls = 0;
  let healthCalls = 0;
  const statusReqs = [];
  const healthReqs = [];
  let failSync = false;
  let activeSyncs = 0;
  let maxActiveSyncs = 0;
  const started = [];
  class FakeBroadcastChannel {
    constructor(name) { this.name = name; FakeBroadcastChannel.last = this; }
    postMessage(msg) { posted.push(msg); }
    close() { this.closed = true; }
  }
  const context = {
    console,
    Date,
    Math,
    JSON,
    setTimeout,
    clearTimeout,
    BroadcastChannel: FakeBroadcastChannel,
    cindy: {
      node: {
        async request(req) {
          if (req.method === 'status') {
            statusCalls += 1;
            statusReqs.push({ params: req.params, timeoutMs: req.timeoutMs });
            return { ok: true, result: {
              ok: true, output: 'Hermes Agent v1.2.3\nEXTRA STATUS DETAIL', mode: 'local', target: 'profile work',
              hostLabel: 'MyHost', targetLabel: 'MyHost · work',
              modelCache: { source: 'local', hasCache: true, fresh: true, stale: false, modelCount: 2, lastError: null, refreshing: false },
            } };
          }
          if (req.method === 'connectionHealth') {
            healthCalls += 1;
            healthReqs.push({ params: req.params, timeoutMs: req.timeoutMs });
            return { ok: true, result: {
              ok: true, state: 'degraded', reasonCode: 'provider-drift', mode: 'local',
              hostLabel: 'MyHost', targetLabel: 'MyHost · work', generatedAt: '2026-12-24T00:00:00.000Z',
              failureCount: 1, lastAttemptAt: 1766550000000, lastSuccessAt: 1766540000000,
              nextRefreshAt: 1766550300000, nextRetryAt: 1766550030000, lastError: 'provider-drift',
              actions: ['sync-provider', 'run-diagnostics'],
              history: { count: 3, lastChangeAt: 1766550000000, lastState: 'degraded', lastReasonCode: 'provider-drift', lastFailureCount: 1, blockedCount: 1, degradedCount: 2, unhealthyCount: 3 },
              components: {
                hermes: { state: 'healthy', found: true, source: 'configured', failureCount: 1, lastSuccessAt: 1766540000000, nextRetryAt: 1766550030000 },
                profile: { state: 'healthy', exists: true, profile: 'work' },
                gateway: { state: 'unknown', probeState: 'unknown', probed: false, ms: 0, detail: 'not probed' },
                modelCache: { state: 'healthy', source: 'local', modelCount: 2, fresh: true, lastError: null },
                providerSync: { state: 'drift', checked: true, providerId: 'acme', scope: 'full', drift: { changed: true, kinds: ['baseUrl', 'models'], baseUrlChanged: true, models: { added: 1, removed: 2 }, defaultModelChanged: false } },
                updateLock: { state: 'healthy', active: false, source: '' },
              },
              status: { ok: true, output: 'FULL STATUS OUTPUT SHOULD NOT BE COPIED' },
              lastSuccess: { at: 1766540000000, output: 'FULL OUTPUT', version: 'v1.2.3', target: 'profile work', timings: { versionMs: 10 } },
            } };
          }
          if (req.method === 'models') return { ok: true, result: [] };
          if (req.method === 'http/configure') return { ok: true, result: { ok: false, active: false } };
          if (req.method === 'setConfig') return { ok: true, result: { ok: true, config: Object.assign({}, req.params) } };
          if (req.method === 'getConfig') return { ok: true, result: {} };
          if (req.method === 'syncFromCindy') {
            syncCalls += 1;
            activeSyncs += 1;
            maxActiveSyncs = Math.max(maxActiveSyncs, activeSyncs);
            await new Promise((resolve) => setTimeout(resolve, 25));
            activeSyncs -= 1;
            if (failSync) return { ok: true, result: { ok: false, error: 'provider-not-found', providerId: 'newapi' } };
            return { ok: true, result: { ok: true, source: 'cindy', changed: false, providerId: 'newapi', baseUrl: 'http://10.1.1.22:3000/v1' } };
          }
          return { ok: false, message: 'unknown' };
        },
      },
      onHostMessage(fn) { hostHandler = fn; },
      async send(payload) { sent.push(payload); },
      host: { async call() { return { content: [{ type: 'text', text: '{}' }] }; } },
    },
    async fetch(url, opts) {
      if (url === '/harnesses' && opts && opts.method === 'PUT') {
        putBodies.push(JSON.parse(opts.body));
        return { ok: true, status: 200, async text() { return ''; } };
      }
      return { ok: true, status: 200, async text() { return ''; } };
    },
  };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8'), context, { filename: 'main.js' });
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(syncCalls >= 1);
  assert.equal(maxActiveSyncs, 1);

  // Concurrent status tool and config save must not overlap worker sync requests.
  const channel = FakeBroadcastChannel.last;
  const statusBeforeTool = statusCalls;
  const healthBeforeTool = healthCalls;
  const toolPromise = hostHandler({ type: 'tool-call', tool: 'hermes_status', callId: 'call-1' });
  const savePromise = channel.onmessage({ data: { type: 'config-save', reqId: 'save-concurrent', config: { mode: 'local', profile: 'work' } } });
  await Promise.all([toolPromise, savePromise]);
  // One status request for the tool and one for the concurrent config-save publish;
  // the optional health summary adds no extra status/CLI request.
  assert.equal(statusCalls, statusBeforeTool + 2);
  assert.equal(healthCalls, healthBeforeTool + 1);
  assert.equal(maxActiveSyncs, 1);
  const toolResult = sent.find((m) => m.type === 'tool-result' && m.callId === 'call-1');
  assert.ok(toolResult && toolResult.ok);
  assert.equal(toolResult.result.sync.ok, true);
  assert.equal(toolResult.result.sync.status, 'ok');
  assert.equal(typeof toolResult.result.sync.lastAttemptAt, 'number');
  assert.equal(typeof toolResult.result.sync.lastSuccessAt, 'number');
  assert.equal(toolResult.result.sync.failureCount, 0);
  assert.equal(toolResult.result.publish.sync.status, 'ok');
  assert.equal(toolResult.result.health.state, 'degraded');
  assert.equal(toolResult.result.health.reasonCode, 'provider-drift');
  assert.equal(toolResult.result.health.failureCount, 1);
  assert.equal(toolResult.result.health.lastAttemptAt, 1766550000000);
  assert.equal(toolResult.result.health.lastSuccessAt, 1766540000000);
  assert.equal(toolResult.result.health.nextRetryAt, 1766550030000);
  assert.equal(toolResult.result.health.components.providerSync.state, 'drift');
  assert.deepEqual(toolResult.result.health.components.providerSync.drift.kinds, ['baseUrl', 'models']);
  assert.deepEqual(toolResult.result.health.actions, ['sync-provider', 'run-diagnostics']);
  assert.equal(toolResult.result.health.history.count, 3);
  assert.equal(toolResult.result.health.history.lastState, 'degraded');
  assert.equal(toolResult.result.health.history.blockedCount, 1);
  assert.equal(toolResult.result.health.components.providerSync.drift.models.added, 1);
  assert.equal(toolResult.result.health.lastSuccess.version, 'v1.2.3');
  assert.equal(toolResult.result.health.lastSuccess.output, undefined);
  assert.equal(toolResult.result.health.status, undefined);
  assert.ok(!JSON.stringify(toolResult.result.health).includes('FULL STATUS OUTPUT'));
  const saved = posted.find((m) => m.reqId === 'save-concurrent');
  assert.equal(saved.ok, true);
  assert.equal(saved.sync.status, 'ok');

  // Refresh requested is not suppressed by the publish throttle.
  const putCountBefore = putBodies.length;
  await hostHandler({ type: 'harnesses-refresh-requested' });
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(putBodies.length > putCountBefore);

  // A failed sync is reported and increments failureCount; a later success resets it.
  failSync = true;
  await hostHandler({ type: 'tool-call', tool: 'hermes_status', callId: 'call-2' });
  const failed = sent.find((m) => m.type === 'tool-result' && m.callId === 'call-2');
  assert.ok(failed && failed.ok);
  assert.equal(failed.result.sync.ok, false);
  assert.equal(failed.result.sync.status, 'error');
  assert.equal(failed.result.sync.error, 'provider-not-found');
  assert.ok(failed.result.sync.failureCount >= 1);
  assert.equal(failed.result.sync.lastError, 'provider-not-found');

  failSync = false;
  await hostHandler({ type: 'tool-call', tool: 'hermes_status', callId: 'call-3' });
  const recovered = sent.find((m) => m.type === 'tool-result' && m.callId === 'call-3');
  assert.equal(recovered.result.sync.status, 'ok');
  assert.equal(recovered.result.sync.failureCount, 0);
  assert.equal(recovered.result.sync.lastError, null);
  assert.equal(recovered.result.output.includes('EXTRA STATUS DETAIL'), true);
  assert.ok(recovered.result.publish && recovered.result.publish.sync);

  const statusReqsBefore = statusReqs.length;
  const healthReqsBefore = healthReqs.length;
  await hostHandler({ type: 'tool-call', tool: 'hermes_status', callId: 'call-4', args: { refresh: true, compact: true } });
  const compactRes = sent.find((m) => m.type === 'tool-result' && m.callId === 'call-4');
  assert.ok(compactRes && compactRes.ok);
  const refreshStatusReq = statusReqs[statusReqsBefore];
  assert.deepEqual(JSON.parse(JSON.stringify(refreshStatusReq.params)), { refresh: true });
  assert.equal(refreshStatusReq.timeoutMs, 25000);
  const refreshHealthReq = healthReqs[healthReqsBefore];
  assert.deepEqual(JSON.parse(JSON.stringify(refreshHealthReq.params)), { refresh: true, light: true });
  assert.equal(compactRes.result.ok, true);
  assert.equal(compactRes.result.mode, 'local');
  assert.equal(compactRes.result.target, 'profile work');
  assert.equal(compactRes.result.version, '1.2.3');
  assert.equal(compactRes.result.hostLabel, 'MyHost');
  assert.equal(compactRes.result.targetLabel, 'MyHost · work');
  assert.equal(compactRes.result.output, undefined);
  assert.equal(compactRes.result.models, undefined);
  assert.equal(compactRes.result.modelCache.modelCount, 2);
  assert.equal(compactRes.result.sync.status, 'ok');
  assert.equal(compactRes.result.sync.baseUrl, undefined);
  assert.equal(compactRes.result.publish.http, 200);
  assert.equal(compactRes.result.publish.available, true);
  assert.equal(compactRes.result.publish.models, 0);
  assert.equal(compactRes.result.publish.sync, undefined);
  assert.equal(compactRes.result.publish.modelCache, undefined);
  assert.equal(compactRes.result.health.state, 'degraded');
  assert.ok(!JSON.stringify(compactRes.result).includes('EXTRA STATUS DETAIL'));
});

test('HTTP ACP parses chunked CRLF multi-line SSE and aborts cancelled streams', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const settings = path.join(dir, 'settings.json');
  const runtime = path.join(dir, 'runtime.json');
  const remoteLog = [];
  let stopCalls = 0;
  let cancelReadyResolve = null;
  const cancelReady = new Promise((resolve) => { cancelReadyResolve = resolve; });
  let cancelStreamRes = null;

  const remote = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      remoteLog.push({ method: req.method, url: req.url, auth: req.headers.authorization });
      if (req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', version: '1.2.3' }));
        return;
      }
      if (req.url === '/v1/capabilities') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'hermes.api_server.capabilities' }));
        return;
      }
      if (req.url === '/api/model/options') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ model: 'm1', provider: 'newapi', providers: [{ slug: 'newapi', is_current: true, models: ['m1'] }] }));
        return;
      }
      if (req.url === '/api/sessions' && req.method === 'POST') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ session: { id: 'remote-s2' } }));
        return;
      }
      if (req.url === '/api/sessions/remote-s2/chat/stream' && req.method === 'POST') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        if (body.includes('cancel-me')) {
          res.write('event: run.started\r\ndata: {"run_id":"run2"}\r\n\r\n');
          cancelStreamRes = res;
          if (cancelReadyResolve) cancelReadyResolve();
          return;
        }
        if (body.includes('oversize-me')) {
          res.write('event: assistant.delta\ndata: {"delta":"' + 'x'.repeat(1024 * 1024 + 100) + '"}\n\n');
          res.end();
          return;
        }
        const chunks = [
          '\uFEFF: keepalive\r\nid: 1\r\nevent: assistant.delta\r\ndata: {"event":"assistant.delta",\r\ndata: "delta":"Hel"}\r\n\r\n',
          'event: assistant.delta\r\ndata: {"delta":"lo"}\r\n\r\n',
          'retry: 1000\r\nevent: run.completed\r\ndata: {"event":"run.completed"}\r\n\r\ndata: [DONE]\r\n\r\n',
        ];
        let i = 0;
        const sendNext = () => {
          if (i >= chunks.length) { res.end(); return; }
          res.write(chunks[i++]);
          setTimeout(sendNext, 5);
        };
        sendNext();
        return;
      }
      if (req.url === '/v1/runs/run2/stop' && req.method === 'POST') {
        stopCalls += 1;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        if (cancelStreamRes) { try { cancelStreamRes.end(); } catch { /* ignore */ } }
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'not found' } }));
    });
  });
  await new Promise((resolve) => remote.listen(0, '127.0.0.1', resolve));
  const remoteUrl = 'http://127.0.0.1:' + remote.address().port;
  const checked = config.validateConfig({
    mode: 'http', profile: 'cindy', hermesPath: '', sshHost: '', sshCwd: '',
    baseUrl: remoteUrl, allowInsecureHttp: true,
  });
  assert.equal(checked.ok, true);
  config.writeConfig(checked.config, { settingsFile: settings });

  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings, HERMES_HARNESS_RUNTIME: runtime });
  let child = null;
  try {
    const cfgRes = await worker.call('http/configure', { token: 'remote-secret' });
    assert.equal(cfgRes.result.ok, true);
    child = spawn(process.execPath, [path.join(ROOT, 'hermes-acp.js')], {
      env: Object.assign({}, process.env, { HERMES_HARNESS_SETTINGS: settings, HERMES_HARNESS_RUNTIME: runtime }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let buf = '';
    const pending = new Map();
    const notifications = [];
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.method) { notifications.push(msg); continue; }
        const waiter = pending.get(msg.id);
        if (waiter) { pending.delete(msg.id); waiter(msg); }
      }
    });
    let seq = 0;
    const rpc = (method, params) => new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('rpc timeout: ' + method)); }, 10000);
      pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
    await rpc('initialize', { protocolVersion: 1 });
    const created = await rpc('session/new', { cwd: '/tmp', mcpServers: [] });
    assert.equal(created.result.sessionId, 'remote-s2');

    const first = await rpc('session/prompt', { sessionId: 'remote-s2', prompt: 'chunk-me' });
    assert.equal(first.result.stopReason, 'end_turn');
    const deltas = notifications
      .filter((m) => m.method === 'session/update' && m.params.sessionUpdate === 'agent_message_chunk')
      .map((m) => m.params.content.text).join('');
    assert.equal(deltas, 'Hello');

    const promptPromise = rpc('session/prompt', { sessionId: 'remote-s2', prompt: 'cancel-me' });
    await cancelReady;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 'remote-s2' } }) + '\n');
    const cancelled = await promptPromise;
    assert.equal(cancelled.result.stopReason, 'cancelled');
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(stopCalls, 1);
    assert.ok(remoteLog.filter((r) => r.url.startsWith('/v1/runs/')).every((r) => r.auth === 'Bearer remote-secret'));

    const oversize = await rpc('session/prompt', { sessionId: 'remote-s2', prompt: 'oversize-me' });
    assert.ok(oversize.error);
    assert.match(oversize.error.message, /SSE event exceeded/);
  } finally {
    if (child) { child.stdin.end(); child.kill(); }
    worker.stop();
    remote.close();
  }
});


test('logic page periodic sync uses jittered exponential backoff and stops on pagehide', async () => {
  const vm = require('node:vm');
  let failSync = false;
  let channelObj = null;
  const listeners = {};
  const timers = new Map();
  const delays = [];
  let nextTimer = 1;
  class FakeBroadcastChannel {
    constructor() { channelObj = this; }
    postMessage() {}
    close() { this.closed = true; }
  }
  const context = {
    console,
    Date,
    Math,
    JSON,
    BroadcastChannel: FakeBroadcastChannel,
    window: {
      addEventListener(name, fn) { listeners[name] = fn; },
    },
    setTimeout(fn, delay) {
      const id = nextTimer++;
      timers.set(id, fn);
      delays.push(delay);
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    cindy: {
      node: {
        async request(req) {
          if (req.method === 'status') return { ok: true, result: { ok: true, output: 'Hermes Agent v1.2.3', mode: 'local' } };
          if (req.method === 'models') return { ok: true, result: [] };
          if (req.method === 'http/configure') return { ok: true, result: { ok: false, active: false } };
          if (req.method === 'syncFromCindy') {
            if (failSync) return { ok: true, result: { ok: false, error: 'db-busy' } };
            return { ok: true, result: { ok: true, source: 'cindy', changed: false, providerId: 'newapi', baseUrl: 'http://10.1.1.22:3000/v1' } };
          }
          return { ok: false, message: 'unknown' };
        },
      },
      onHostMessage() {},
      async send() {},
    },
    async fetch() { return { ok: true, status: 200, async text() { return ''; } }; },
  };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8'), context, { filename: 'main.js' });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(timers.size, 1);
  assert.ok(delays[delays.length - 1] >= 51000 && delays[delays.length - 1] <= 69000);

  failSync = true;
  const runTimers = async () => {
    const entries = Array.from(timers.entries());
    timers.clear();
    for (const [, fn] of entries) await fn();
    await new Promise((r) => setTimeout(r, 50));
  };
  await runTimers();
  // 60s base doubles to 120s on the first failure, with ±15% jitter.
  assert.ok(delays[delays.length - 1] >= 102000 && delays[delays.length - 1] <= 138000);

  failSync = false;
  await runTimers();
  assert.ok(delays[delays.length - 1] >= 51000 && delays[delays.length - 1] <= 69000);

  assert.ok(typeof listeners.pagehide === 'function');
  listeners.pagehide();
  assert.equal(timers.size, 0);
  assert.equal(channelObj.closed, true);
});


test('config validates SSH port, identity, ProxyJump, remote hermes path and extra args', () => {
  const defaults = config.readConfig({ settingsFile: path.join(tempDir(), 'none.json'), env: {} });
  assert.equal(defaults.sshPort, '');
  assert.equal(defaults.sshIdentityFile, '');
  assert.equal(defaults.sshProxyJump, '');
  assert.equal(defaults.sshHermesPath, '');
  assert.equal(defaults.sshExtraArgs, '');

  const ok = config.validateConfig({
    mode: 'ssh', profile: 'cindy', sshHost: 'root@10.1.1.55',
    sshPort: '2222', sshIdentityFile: '~/.ssh/id_ed25519',
    sshProxyJump: 'jump@bastion:22', sshHermesPath: '/opt/hermes/bin/hermes',
    sshExtraArgs: '-4 -o ConnectTimeout=10 -o "StrictHostKeyChecking=accept-new"',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.config.sshPort, '2222');
  assert.equal(config.validateConfig({ mode: 'ssh', profile: 'cindy', sshHost: 'u@h', sshPort: '0' }).error, 'invalid-sshPort');
  assert.equal(config.validateConfig({ mode: 'ssh', profile: 'cindy', sshHost: 'u@h', sshPort: '70000' }).error, 'invalid-sshPort');
  assert.equal(config.validateConfig({ mode: 'ssh', profile: 'cindy', sshHost: 'u@h', sshIdentityFile: '.ssh/id' }).error, 'invalid-sshIdentityFile');
  assert.equal(config.validateConfig({ mode: 'ssh', profile: 'cindy', sshHost: 'u@h', sshProxyJump: '-oProxyCommand=id' }).error, 'invalid-sshProxyJump');
  assert.equal(config.validateConfig({ mode: 'ssh', profile: 'cindy', sshHost: 'u@h', sshHermesPath: 'hermes;rm -rf /' }).error, 'invalid-sshHermesPath');
  assert.equal(config.validateConfig({ mode: 'ssh', profile: 'cindy', sshHost: 'u@h', sshExtraArgs: '-o ProxyCommand=id' }).error, 'invalid-sshExtraArgs');
  assert.equal(config.validateConfig({ mode: 'ssh', profile: 'cindy', sshHost: 'u@h', sshExtraArgs: '-L 8080:localhost:80' }).error, 'invalid-sshExtraArgs');
});

test('ssh argument builder expands identity and rejects unsafe extra arguments', () => {
  const dir = tempDir();
  const args = ssh.buildSshArgs({
    sshHost: 'root@10.1.1.55', sshPort: '2222', sshIdentityFile: '~/.ssh/id_ed25519',
    sshProxyJump: 'jump@bastion:22', sshExtraArgs: '-4 -o ConnectTimeout=10',
    sshHermesPath: '/opt/hermes/bin/hermes',
  }, ssh.remoteHermesCommand({ sshHermesPath: '/opt/hermes/bin/hermes' }, ['acp']), { home: dir, env: {} });
  assert.equal(args[args.indexOf('-p') + 1], '2222');
  assert.equal(args[args.indexOf('-i') + 1], path.join(dir, '.ssh', 'id_ed25519'));
  assert.equal(args[args.indexOf('-J') + 1], 'jump@bastion:22');
  assert.ok(args.includes('-4'));
  assert.equal(args[args.lastIndexOf('-o') + 1], 'ConnectTimeout=10');
  assert.equal(args[args.length - 2], 'root@10.1.1.55');
  assert.equal(args[args.length - 1], "'/opt/hermes/bin/hermes' acp");
  assert.equal(ssh.parseSshExtraArgs('-4 -o ConnectTimeout=10').ok, true);
  assert.equal(ssh.parseSshExtraArgs('-o ProxyCommand=id').ok, false);
  assert.equal(ssh.parseSshExtraArgs('-J other').ok, false);
  assert.equal(ssh.parseSshExtraArgs('"unclosed').ok, false);
  assert.equal(ssh.parseRemoteHome('/home/tester\n'), '/home/tester');
  assert.equal(ssh.parseRemoteHome('relative/path'), '');
  assert.equal(ssh.parseRemoteHome(''), '');
  assert.deepEqual(ssh.remoteProfileArgs({ sshProfile: '' }), []);
  assert.deepEqual(ssh.remoteProfileArgs({ sshProfile: 'default' }), []);
  assert.deepEqual(ssh.remoteProfileArgs({ sshProfile: 'work' }), ['-p', 'work']);
  assert.equal(ssh.remoteHermesCommand({ sshHermesPath: '~/bin/hermes' }, ['acp']), '\"$HOME\"/\'bin/hermes\' acp');
  assert.match(ssh.remoteStatusCommand({ sshProfile: 'work' }), /hermes -p work acp --check/);
});

test('worker discovers local ACP models, publishes them and caches repeated lookups', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'hermes-models');
  const log = path.join(dir, 'models.log');
  const script = `#!${process.execPath}
const fs = require('fs');
const readline = require('readline');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, 'ARGV ' + JSON.stringify(args) + '\\n');
if (args.includes('--version')) { console.log('Hermes Agent v1.2.3'); process.exit(0); }
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { agentCapabilities: {} } }));
  } else if (msg.method === 'session/new') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {
      sessionId: 'models-s1',
      models: {
        currentModelId: 'custom:newapi:deepseek-v4.1-flash',
        availableModels: [
          { modelId: 'custom:newapi:deepseek-v4.1-flash', name: 'deepseek-v4.1-flash', description: 'Provider: newapi • current' },
          { modelId: 'custom:newapi:Qwen4-35B-A3B', name: 'Qwen4-35B-A3B', description: 'Provider: newapi' },
          { modelId: 'custom:newapi:deepseek-v4.1-flash', name: 'duplicate' },
        ],
      },
    } }));
  }
});
`;
  const binPath = writeExecutable(bin, script);
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({ mode: 'local', profile: 'cindy', hermesPath: binPath, sshHost: '', sshCwd: '' }, { settingsFile: settings });
  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings });
  try {
    const first = await worker.call('models');
    assert.equal(first.result.length, 2);
    assert.deepEqual(first.result[0], {
      id: 'custom:newapi:deepseek-v4.1-flash',
      name: 'deepseek-v4.1-flash',
      description: 'Provider: newapi • current',
    });
    assert.equal(first.result[1].id, 'custom:newapi:Qwen4-35B-A3B');
    const second = await worker.call('models');
    assert.deepEqual(second.result, first.result);
    const lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).filter((l) => l.startsWith('ARGV '));
    assert.equal(lines.length, 1);
  } finally {
    worker.stop();
  }
});

test('worker reuses disk model cache after restart and refreshes stale cache in background', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'hermes-models');
  const log = path.join(dir, 'models.log');
  const state = path.join(dir, 'state.txt');
  const settings = path.join(dir, 'settings.json');
  const cacheFile = path.join(dir, 'model-cache.json');
  fs.writeFileSync(state, 'm1');
  const script = `#!${process.execPath}
const fs = require('fs');
const readline = require('readline');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, 'ARGV ' + JSON.stringify(args) + '\\n');
const model = fs.readFileSync(${JSON.stringify(state)}, 'utf8').trim() || 'm1';
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { agentCapabilities: {} } }));
  } else if (msg.method === 'session/new') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {
      sessionId: 'cache-s1',
      models: { availableModels: [{ modelId: 'custom:newapi:' + model, name: model }] },
    } }));
  }
});
`;
  const binPath = writeExecutable(bin, script);
  config.writeConfig({ mode: 'local', profile: 'cindy', hermesPath: binPath, sshHost: '', sshCwd: '' }, { settingsFile: settings });
  const argvCount = () => fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('ARGV ')).length;
  const env = { HOME: home, HERMES_HARNESS_SETTINGS: settings };
  const worker1 = spawnWorker(env);
  try {
    const first = await worker1.call('models');
    assert.deepEqual(first.result, [{ id: 'custom:newapi:m1', name: 'm1' }]);
    assert.equal(argvCount(), 1);
    const second = await worker1.call('models');
    assert.deepEqual(second.result, first.result);
    assert.equal(argvCount(), 1);
    const status = await worker1.call('modelCacheStatus');
    assert.equal(status.result.ok, true);
    assert.equal(status.result.source, 'local');
    assert.equal(status.result.kind, 'acp');
    assert.equal(status.result.hasCache, true);
    assert.equal(status.result.fresh, true);
    assert.equal(status.result.modelCount, 1);
    assert.ok(status.result.updatedAt > 0);
  } finally {
    worker1.stop();
  }
  assert.ok(fs.existsSync(cacheFile));

  const worker2 = spawnWorker(env);
  try {
    // A brand new worker serves the disk cache without spawning a temporary ACP session.
    const reused = await worker2.call('models');
    assert.deepEqual(reused.result, [{ id: 'custom:newapi:m1', name: 'm1' }]);
    assert.equal(argvCount(), 1);

    // Expire the cached record and change the model catalog. The stale entry is returned
    // immediately while a background refresh replaces it on disk.
    const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    const key = Object.keys(parsed.records)[0];
    parsed.records[key].updatedAt = Date.now() - 31 * 60 * 1000;
    parsed.records[key].lastAttemptAt = parsed.records[key].updatedAt;
    fs.writeFileSync(cacheFile, JSON.stringify(parsed) + '\n');
    fs.writeFileSync(state, 'm2');

    const stale = await worker2.call('models');
    assert.deepEqual(stale.result, [{ id: 'custom:newapi:m1', name: 'm1' }]);
    const deadline = Date.now() + 6000;
    let refreshed = null;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      try {
        const current = JSON.parse(fs.readFileSync(cacheFile, 'utf8'))[ 'records' ] || {};
        const record = current[key];
        if (record && Array.isArray(record.models) && record.models[0] && record.models[0].id === 'custom:newapi:m2') {
          refreshed = record;
          break;
        }
      } catch { /* cache is being atomically replaced */ }
    }
    assert.ok(refreshed, 'background refresh did not update disk cache');
    assert.equal(refreshed.lastError, null);
    const after = await worker2.call('models');
    assert.deepEqual(after.result, [{ id: 'custom:newapi:m2', name: 'm2' }]);
    assert.equal(argvCount(), 2);
  } finally {
    worker2.stop();
  }
});

test('worker background refresh updates stale disk cache without requests', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'hermes-models');
  const log = path.join(dir, 'models.log');
  const state = path.join(dir, 'state.txt');
  const settings = path.join(dir, 'settings.json');
  const cacheFile = path.join(dir, 'model-cache.json');
  const modelCache = require('../node/model-cache.cjs');
  fs.writeFileSync(state, 'fresh-model');
  const script = `#!${process.execPath}
const fs = require('fs');
const readline = require('readline');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, 'ARGV ' + JSON.stringify(args) + '\\n');
const model = fs.readFileSync(${JSON.stringify(state)}, 'utf8').trim();
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { agentCapabilities: {} } }));
  } else if (msg.method === 'session/new') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {
      sessionId: 'bg-s1',
      models: { availableModels: [{ modelId: 'custom:newapi:' + model, name: model }] },
    } }));
  }
});
`;
  const binPath = writeExecutable(bin, script);
  config.writeConfig({ mode: 'local', profile: 'bg', hermesPath: binPath, sshHost: '', sshCwd: '' }, { settingsFile: settings });
  const cfg = config.readConfig({ settingsFile: settings });
  const staleAt = Date.now() - 31 * 60 * 1000;
  modelCache.recordSuccess(cfg, [{ id: 'custom:newapi:old-model', name: 'old-model' }], { modelCacheFile: cacheFile, now: staleAt });

  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings });
  try {
    const deadline = Date.now() + 8000;
    let record = null;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      try {
        const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
        record = parsed.records[Object.keys(parsed.records)[0]];
        if (record && Array.isArray(record.models) && record.models[0] && record.models[0].id === 'custom:newapi:fresh-model') break;
      } catch { /* atomic cache writes */ }
    }
    assert.ok(record && record.models[0].id === 'custom:newapi:fresh-model', 'stale cache was not refreshed in background');
    assert.equal(record.lastError, null);
    assert.ok(record.updatedAt > staleAt);
    const status = await worker.call('modelCacheStatus');
    assert.equal(status.result.fresh, true);
    assert.equal(status.result.stale, false);
    assert.equal(status.result.modelCount, 1);
    assert.ok(status.result.updatedAt > staleAt);
    assert.equal(status.result.nextRefreshAt, status.result.updatedAt + status.result.ttlMs);
    const logText = fs.readFileSync(log, 'utf8');
    assert.ok(logText.split('\n').filter((l) => l.startsWith('ARGV ')).length >= 1);
  } finally {
    worker.stop();
  }
});

test('worker background refresh failure keeps old cache and retries after backoff', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'hermes-models');
  const log = path.join(dir, 'models.log');
  const state = path.join(dir, 'state.txt');
  const settings = path.join(dir, 'settings.json');
  const cacheFile = path.join(dir, 'model-cache.json');
  const modelCache = require('../node/model-cache.cjs');
  fs.writeFileSync(state, 'FAIL');
  const script = `#!${process.execPath}
const fs = require('fs');
const readline = require('readline');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, 'ARGV ' + JSON.stringify(args) + '\\n');
const model = fs.readFileSync(${JSON.stringify(state)}, 'utf8').trim();
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { agentCapabilities: {} } }));
  } else if (msg.method === 'session/new') {
    if (model === 'FAIL') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'discovery failed Authorization: Bearer super-secret' } }));
    } else {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {
        sessionId: 'bg-fail-s1',
        models: { availableModels: [{ modelId: 'custom:newapi:' + model, name: model }] },
      } }));
    }
  }
});
`;
  const binPath = writeExecutable(bin, script);
  config.writeConfig({ mode: 'local', profile: 'bg-fail', hermesPath: binPath, sshHost: '', sshCwd: '' }, { settingsFile: settings });
  const cfg = config.readConfig({ settingsFile: settings });
  const staleAt = Date.now() - 31 * 60 * 1000;
  modelCache.recordSuccess(cfg, [{ id: 'custom:newapi:kept-model', name: 'kept-model' }], { modelCacheFile: cacheFile, now: staleAt });

  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings });
  try {
    const readRecord = () => {
      const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      return parsed.records[Object.keys(parsed.records)[0]];
    };
    const deadline = Date.now() + 8000;
    let record = null;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      record = readRecord();
      if (record && record.lastError) break;
    }
    assert.ok(record && record.lastError, 'background failure was not recorded');
    assert.deepEqual(record.models, [{ id: 'custom:newapi:kept-model', name: 'kept-model' }]);
    assert.equal(record.updatedAt, staleAt);
    assert.ok(!record.lastError.includes('super-secret'), 'background error leaked bearer token');
    const status = await worker.call('modelCacheStatus');
    assert.equal(status.result.hasCache, true);
    assert.equal(status.result.fresh, false);
    assert.equal(status.result.stale, true);
    assert.equal(status.result.modelCount, 1);
    assert.equal(status.result.lastError, record.lastError);
    assert.equal(status.result.nextRefreshAt, record.lastAttemptAt + status.result.failureRetryMs);
    assert.equal(status.result.refreshing, false);

    // The stale models are still served during failure backoff.
    const models = await worker.call('models');
    assert.deepEqual(models.result, [{ id: 'custom:newapi:kept-model', name: 'kept-model' }]);

    // Simulate a retry after the backoff window; discovery now succeeds and replaces the cache.
    fs.writeFileSync(state, 'new-model');
    const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    const key = Object.keys(parsed.records)[0];
    parsed.records[key].lastAttemptAt = Date.now() - 61 * 1000;
    fs.writeFileSync(cacheFile, JSON.stringify(parsed) + '\n');
    const retry = await worker.call('models');
    assert.deepEqual(retry.result, [{ id: 'custom:newapi:kept-model', name: 'kept-model' }]);
    const recoverDeadline = Date.now() + 8000;
    let recovered = null;
    while (Date.now() < recoverDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      recovered = readRecord();
      if (recovered && recovered.models && recovered.models[0] && recovered.models[0].id === 'custom:newapi:new-model') break;
    }
    assert.ok(recovered && recovered.models[0].id === 'custom:newapi:new-model', 'recovered model cache was not written');
    assert.equal(recovered.lastError, null);
  } finally {
    worker.stop();
  }
});

test('worker refreshModelCatalog bypasses cache freshness and keeps old cache on failure', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'hermes-models');
  const log = path.join(dir, 'models.log');
  const state = path.join(dir, 'state.txt');
  const settings = path.join(dir, 'settings.json');
  const cacheFile = path.join(dir, 'model-cache.json');
  const modelCache = require('../node/model-cache.cjs');
  fs.writeFileSync(state, 'manual-new');
  const script = `#!${process.execPath}
const fs = require('fs');
const readline = require('readline');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, 'ARGV ' + JSON.stringify(args) + '\\n');
const model = fs.readFileSync(${JSON.stringify(state)}, 'utf8').trim();
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { agentCapabilities: {} } }));
  } else if (msg.method === 'session/new') {
    if (model === 'FAIL') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'manual refresh failed' } }));
    } else {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {
        sessionId: 'manual-s1',
        models: { availableModels: [{ modelId: 'custom:newapi:' + model, name: model }] },
      } }));
    }
  }
});
`;
  const binPath = writeExecutable(bin, script);
  config.writeConfig({ mode: 'local', profile: 'manual', hermesPath: binPath, sshHost: '', sshCwd: '' }, { settingsFile: settings });
  const cfg = config.readConfig({ settingsFile: settings });
  modelCache.recordSuccess(cfg, [{ id: 'custom:newapi:manual-old', name: 'manual-old' }], { modelCacheFile: cacheFile, now: Date.now() });
  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings, HERMES_HARNESS_DATA_DIR: dir });
  try {
    const argCount = () => fs.existsSync(log)
      ? fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('ARGV ')).length : 0;
    const first = await worker.call('models');
    assert.deepEqual(first.result, [{ id: 'custom:newapi:manual-old', name: 'manual-old' }]);
    assert.equal(argCount(), 0, 'fresh cache should not trigger discovery');

    const refreshed = await worker.call('refreshModelCatalog', { config: { mode: 'local', profile: 'manual', hermesPath: binPath } });
    assert.equal(refreshed.result.ok, true);
    assert.deepEqual(refreshed.result.models, [{ id: 'custom:newapi:manual-new', name: 'manual-new' }]);
    assert.equal(refreshed.result.status.modelCount, 1);
    assert.equal(refreshed.result.status.fresh, true);
    assert.equal(argCount(), 1);

    fs.writeFileSync(state, 'FAIL');
    // Make the cache fresh again so a failed forced refresh is the only reason for the error.
    modelCache.recordSuccess(cfg, [{ id: 'custom:newapi:manual-new', name: 'manual-new' }], { modelCacheFile: cacheFile, now: Date.now() });
    const failed = await worker.call('refreshModelCatalog', { config: { mode: 'local', profile: 'manual', hermesPath: binPath } });
    assert.equal(failed.result.ok, false);
    assert.equal(failed.result.error, 'no-models-discovered');
    assert.deepEqual(failed.result.models, [{ id: 'custom:newapi:manual-new', name: 'manual-new' }]);
    assert.equal(failed.result.status.modelCount, 1);
    assert.equal(failed.result.status.fresh, false);
    assert.ok(failed.result.status.lastError);
    const onDisk = modelCache.getEntry(cfg, { modelCacheFile: cacheFile });
    assert.deepEqual(onDisk.models, [{ id: 'custom:newapi:manual-new', name: 'manual-new' }]);

    const bad = await worker.call('refreshModelCatalog', { config: { profile: 'bad name' } });
    assert.equal(bad.result.ok, false);
    assert.equal(bad.result.error, 'invalid-profile');
  } finally {
    worker.stop();
  }
});

test('worker discovers SSH ACP models with full SSH parameters', { skip: process.platform === 'win32' }, async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const log = path.join(dir, 'ssh-models.log');
  const fakeSsh = path.join(binDir, 'ssh');
  const script = `#!${process.execPath}
const fs = require('fs');
const readline = require('readline');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, 'ARGV ' + JSON.stringify(args) + '\\n');
if (String(args[args.length - 1] || '').includes('printf %s')) { console.log('/home/tester'); process.exit(0); }
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { agentCapabilities: {} } }));
  } else if (msg.method === 'session/new') {
    fs.appendFileSync(${JSON.stringify(log)}, 'NEW ' + JSON.stringify(msg.params) + '\\n');
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {
      sessionId: 'ssh-s1',
      models: { availableModels: [{ modelId: 'custom:newapi:deepseek-v4.1-flash', name: 'deepseek-v4.1-flash' }] },
    } }));
  }
});
`;
  writeExecutable(fakeSsh, script);
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({
    mode: 'ssh', profile: 'cindy', hermesPath: '',
    sshHost: 'root@10.1.1.55', sshCwd: '', sshPort: '2222',
    sshIdentityFile: '~/.ssh/id_ed25519', sshProxyJump: 'jump@bastion:22',
    sshHermesPath: '/opt/hermes/bin/hermes', sshExtraArgs: '-4 -o ConnectTimeout=10',
  }, { settingsFile: settings });
  const worker = spawnWorker({
    HOME: home, HERMES_HARNESS_SETTINGS: settings,
    PATH: binDir + path.delimiter + process.env.PATH,
  });
  try {
    const result = await worker.call('models');
    assert.deepEqual(result.result, [{ id: 'custom:newapi:deepseek-v4.1-flash', name: 'deepseek-v4.1-flash' }]);
    const logLines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
    const logged = logLines.filter((l) => l.startsWith('ARGV ')).map((l) => JSON.parse(l.slice(5)));
    assert.equal(logged.length, 2);
    const homeArgs = logged.find((a) => String(a[a.length - 1]).includes('printf %s'));
    assert.ok(homeArgs);
    const argv = logged.find((a) => a !== homeArgs);
    assert.equal(argv[argv.indexOf('-p') + 1], '2222');
    assert.equal(argv[argv.indexOf('-i') + 1], path.join(home, '.ssh', 'id_ed25519'));
    assert.equal(argv[argv.indexOf('-J') + 1], 'jump@bastion:22');
    assert.ok(argv.includes('-4'));
    assert.equal(argv[argv.lastIndexOf('-o') + 1], 'ConnectTimeout=10');
    assert.equal(argv[argv.length - 2], 'root@10.1.1.55');
    assert.equal(argv[argv.length - 1], "'/opt/hermes/bin/hermes' acp");
    const newParams = JSON.parse(logLines.find((l) => l.startsWith('NEW ')).slice(4));
    assert.equal(newParams.cwd, '/home/tester');
    assert.deepEqual(newParams.mcpServers, []);
  } finally {
    worker.stop();
  }
});


test('yaml sync preserves CRLF, comments and parses quoted scalars', () => {
  const crlf = 'model:\r\n  provider: "newapi"\r\n  base_url: \'https://old.example/v1\' # keep this comment\r\nproviders:\r\n  newapi:\r\n    base_url: http://old.example/v1\r\n';
  assert.equal(yamlSync.getScalar(crlf, ['model', 'base_url']), 'https://old.example/v1');
  assert.equal(yamlSync.getScalar(crlf, ['providers', 'newapi', 'base_url']), 'http://old.example/v1');
  const updated = yamlSync.setScalar(crlf, ['model', 'base_url'], 'http://10.1.1.22:3000/v1');
  assert.ok(updated.includes('\r\n'));
  assert.ok(updated.includes('# keep this comment'));
  assert.equal(yamlSync.getScalar(updated, ['model', 'base_url']), 'http://10.1.1.22:3000/v1');
  assert.equal(yamlSync.getScalar(updated, ['providers', 'newapi', 'base_url']), 'http://old.example/v1');

  const noNewline = 'model:\n  base_url: https://old.example/v1';
  assert.equal(yamlSync.setScalar(noNewline, ['model', 'base_url'], 'https://new.example/v1'), 'model:\n  base_url: https://new.example/v1');
  const quoted = yamlSync.setScalar('model:\n  base_url: https://old.example/v1\n', ['model', 'base_url'], 'https://new.example/v1?x=1#y');
  assert.equal(yamlSync.getScalar(quoted, ['model', 'base_url']), 'https://new.example/v1?x=1#y');
  assert.match(quoted, /base_url: "https:\/\/new\.example\/v1\?x=1#y"/);
});

test('worker syncFromCindy reports missing database, schema drift and invalid base URL', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const cindy = path.join(dir, 'cindy');
  fs.mkdirSync(cindy, { recursive: true });
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({ mode: 'local', profile: 'cindy', hermesPath: '' }, { settingsFile: settings });
  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings, CINDY_DATA_DIR: cindy });
  try {
    const missing = await worker.call('syncFromCindy', {});
    assert.equal(missing.result.ok, false);
    assert.equal(missing.result.error, 'cindy-db-not-found');

    const { DatabaseSync } = require('node:sqlite');
    const dbPath = path.join(cindy, 'cindy-test.db');
    let db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE custom_providers (id text PRIMARY KEY NOT NULL, name text NOT NULL)');
    db.close();
    const schema = await worker.call('syncFromCindy', {});
    assert.equal(schema.result.ok, false);
    assert.equal(schema.result.error, 'cindy-schema-unsupported');

    fs.unlinkSync(dbPath);
    db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE custom_providers (id text PRIMARY KEY NOT NULL, name text NOT NULL, runtimes text NOT NULL)');
    db.prepare('INSERT INTO custom_providers (id,name,runtimes) VALUES (?,?,?)').run('newapi', 'Locl-API', JSON.stringify({ pi: { baseUrl: 'not-a-url' } }));
    db.close();
    const skipped = await worker.call('syncFromCindy', {});
    assert.equal(skipped.result.ok, true);
    assert.equal(skipped.result.skipped, true);
    assert.equal(skipped.result.reason, 'no-provider-configured');

    const skippedPreview = await worker.call('syncPreview', { providerId: '' });
    assert.equal(skippedPreview.result.ok, true);
    assert.equal(skippedPreview.result.skipped, true);
    assert.equal(skippedPreview.result.changed, false);
    assert.equal(skippedPreview.result.reason, 'no-provider-configured');

    config.writeConfig({ mode: 'local', profile: 'cindy', hermesPath: '', cindyProviderId: 'newapi' }, { settingsFile: settings });
    const invalid = await worker.call('syncFromCindy', {});
    assert.equal(invalid.result.ok, false);
    assert.equal(invalid.result.error, 'provider-base-url-invalid');
  } finally {
    worker.stop();
  }
});

test('settings translations stay in sync for all supported locales', () => {
  const source = fs.readFileSync(path.join(ROOT, 'settings.js'), 'utf8').replace(/\r\n/g, '\n');
  const start = source.indexOf('var STR = {');
  const end = source.indexOf('\n  };\n  var t = STR', start);
  const objectText = source.slice(start + 'var STR = '.length, end + 4);
  const table = new Function('return ' + objectText)();
  const baseKeys = Object.keys(table.en).sort();
  for (const lang of ['zh-CN', 'en', 'ja', 'ko']) {
    const dict = table[lang];
    assert.ok(dict, 'missing locale ' + lang);
    assert.deepEqual(Object.keys(dict).sort(), baseKeys, 'top-level keys differ for ' + lang);
    assert.deepEqual(Object.keys(dict.errors).sort(), Object.keys(table.en.errors).sort(), 'error keys differ for ' + lang);
    assert.deepEqual(Object.keys(dict.suggestions).sort(), Object.keys(table.en.suggestions).sort(), 'suggestion keys differ for ' + lang);
    assert.equal(typeof dict.models, 'function');
  }
});


test('yaml mapping entries update model blocks while preserving existing metadata and CRLF', () => {
  const text = 'providers:\r\n  newapi:\r\n    base_url: http://old/v1 # url comment\r\n    models:\r\n      keep-me:\r\n        context_window: 999\r\n      drop-me: {}\r\n';
  assert.deepEqual(yamlSync.getMappingKeys(text, ['providers', 'newapi', 'models']), ['keep-me', 'drop-me']);
  const existing = yamlSync.getMappingEntries(text, ['providers', 'newapi', 'models']);
  const keep = existing.entries.find((e) => e.key === 'keep-me');
  const updated = yamlSync.setMappingEntries(text, ['providers', 'newapi', 'models'], [keep, { key: 'new-model' }]);
  assert.ok(updated.includes('\r\n'));
  assert.deepEqual(yamlSync.getMappingKeys(updated, ['providers', 'newapi', 'models']), ['keep-me', 'new-model']);
  assert.match(updated, /context_window: 999/);
  assert.match(updated, /new-model: \{\}/);
  assert.doesNotMatch(updated, /drop-me/);
  assert.match(updated, /base_url: http:\/\/old\/v1 # url comment/);

  const noModels = 'providers:\n  newapi:\n    base_url: http://old/v1\nmodel:\n  provider: newapi\n';
  const created = yamlSync.setMappingEntries(noModels, ['providers', 'newapi', 'models'], [{ key: 'm1' }, { key: 'm2' }]);
  assert.deepEqual(yamlSync.getMappingKeys(created, ['providers', 'newapi', 'models']), ['m1', 'm2']);
  assert.equal(yamlSync.getScalar(created, ['model', 'provider']), 'newapi');
});

test('worker sync scopes preview and apply base_url, models and default model', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const profileDir = path.join(home, '.hermes', 'profiles', 'work');
  fs.mkdirSync(profileDir, { recursive: true });
  const profileFile = path.join(profileDir, 'config.yaml');
  const original = 'model:\n  default: old-model\n  provider: newapi\n  base_url: https://old.example/v1\nproviders:\n  newapi:\n    base_url: https://old.example/v1\n    model: old-model\n    models:\n      deepseek-v4.1-flash:\n        context_window: 1234\n      old-model: {}\n';
  fs.writeFileSync(profileFile, original);
  const cindy = path.join(dir, 'cindy');
  fs.mkdirSync(cindy, { recursive: true });
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(cindy, 'cindy-test.db'));
  db.exec('CREATE TABLE custom_providers (id text PRIMARY KEY NOT NULL, name text NOT NULL, runtimes text NOT NULL)');
  db.prepare('INSERT INTO custom_providers (id,name,runtimes) VALUES (?,?,?)').run('newapi', 'Locl-API', JSON.stringify({
    pi: {
      baseUrl: 'http://10.1.1.22:3000/v1',
      models: [
        { id: 'deepseek-v4.1-flash' }, { id: 'Qwen4-35B-A3B' },
        { id: 'bge-m3' }, { id: 'laya-decision' },
      ],
    },
  }));
  db.close();
  const settings = path.join(dir, 'settings.json');
  const cfg = config.validateConfig({
    mode: 'local', profile: 'work', hermesPath: '', sshHost: '', sshCwd: '',
    cindyProviderId: 'newapi', syncScope: 'url+models',
  });
  assert.equal(cfg.ok, true);
  config.writeConfig(cfg.config, { settingsFile: settings });
  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings, CINDY_DATA_DIR: cindy });
  try {
    // Preview must not write the file.
    const fullPreview = await worker.call('syncPreview', { providerId: 'newapi', syncScope: 'full' });
    assert.equal(fullPreview.result.ok, true);
    assert.equal(fullPreview.result.changed, true);
    assert.equal(fullPreview.result.scope, 'full');
    assert.deepEqual(fullPreview.result.models.added, ['Qwen4-35B-A3B']);
    assert.deepEqual(fullPreview.result.models.removed, ['old-model']);
    assert.deepEqual(fullPreview.result.models.kept, ['deepseek-v4.1-flash']);
    assert.ok(fullPreview.result.changes.some((c) => c.kind === 'defaultModel' && c.to === 'deepseek-v4.1-flash'));
    assert.ok(fullPreview.result.changes.some((c) => c.kind === 'providerModel' && c.to === 'deepseek-v4.1-flash'));
    assert.equal(fs.readFileSync(profileFile, 'utf8'), original);

    const urlPreview = await worker.call('syncPreview', { providerId: 'newapi', syncScope: 'url' });
    assert.equal(urlPreview.result.ok, true);
    assert.equal(urlPreview.result.models, null);
    assert.ok(urlPreview.result.changes.every((c) => c.kind === 'baseUrl'));

    // url+models applies base_url and model list but leaves the default model alone.
    const applied = await worker.call('syncFromCindy', {});
    assert.equal(applied.result.ok, true);
    assert.equal(applied.result.changed, true);
    assert.equal(applied.result.scope, 'url+models');
    let text = fs.readFileSync(profileFile, 'utf8');
    assert.equal(yamlSync.getScalar(text, ['providers', 'newapi', 'base_url']), 'http://10.1.1.22:3000/v1');
    assert.equal(yamlSync.getScalar(text, ['model', 'base_url']), 'http://10.1.1.22:3000/v1');
    assert.deepEqual(yamlSync.getMappingKeys(text, ['providers', 'newapi', 'models']), ['deepseek-v4.1-flash', 'Qwen4-35B-A3B']);
    assert.match(text, /context_window: 1234/);
    assert.equal(yamlSync.getScalar(text, ['model', 'default']), 'old-model');
    assert.doesNotMatch(text, /bge-m3|laya-decision/);

    // full mode reconciles a default model that is no longer in the model list.
    config.writeConfig(Object.assign({}, cfg.config, { syncScope: 'full' }), { settingsFile: settings });
    const full = await worker.call('syncFromCindy', {});
    assert.equal(full.result.ok, true);
    assert.equal(full.result.scope, 'full');
    assert.ok(full.result.changes.some((c) => c.kind === 'defaultModel'));
    text = fs.readFileSync(profileFile, 'utf8');
    assert.equal(yamlSync.getScalar(text, ['model', 'default']), 'deepseek-v4.1-flash');
    assert.equal(yamlSync.getScalar(text, ['providers', 'newapi', 'model']), 'deepseek-v4.1-flash');

    // Second run is idempotent.
    const again = await worker.call('syncFromCindy', {});
    assert.equal(again.result.ok, true);
    assert.equal(again.result.changed, false);
  } finally {
    worker.stop();
  }
});


test('worker sync creates YAML backups, records redacted history and restores backups', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const dataDir = path.join(dir, 'plugin-data');
  const profileDir = path.join(home, '.hermes', 'profiles', 'work');
  fs.mkdirSync(profileDir, { recursive: true });
  const profileFile = path.join(profileDir, 'config.yaml');
  const original = 'model:\n  provider: newapi\n  base_url: https://old.example/v1\nproviders:\n  newapi:\n    base_url: https://old.example/v1\n';
  fs.writeFileSync(profileFile, original);
  const cindy = path.join(dir, 'cindy');
  fs.mkdirSync(cindy, { recursive: true });
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(cindy, 'cindy-test.db'));
  db.exec('CREATE TABLE custom_providers (id text PRIMARY KEY NOT NULL, name text NOT NULL, runtimes text NOT NULL)');
  db.prepare('INSERT INTO custom_providers (id,name,runtimes) VALUES (?,?,?)').run('newapi', 'Locl-API', JSON.stringify({
    pi: { baseUrl: 'http://10.1.1.22:3000/v1', models: [{ id: 'm1' }] },
  }));
  db.close();
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({ mode: 'local', profile: 'work', hermesPath: '', cindyProviderId: 'newapi', syncScope: 'url+models' }, { settingsFile: settings });
  const worker = spawnWorker({
    HOME: home, HERMES_HARNESS_SETTINGS: settings,
    CINDY_DATA_DIR: cindy, HERMES_HARNESS_DATA_DIR: dataDir,
  });
  try {
    const first = await worker.call('syncFromCindy', {});
    assert.equal(first.result.ok, true);
    assert.equal(first.result.changed, true);
    assert.match(first.result.backup, /^\d{8}-\d{6}-\d{3}-[a-f0-9]{6}\.yaml$/);
    const backupDir = path.join(dataDir, 'backups', 'work');
    const firstBackupFile = path.join(backupDir, first.result.backup);
    assert.equal(fs.readFileSync(firstBackupFile, 'utf8'), original);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(firstBackupFile).mode & 0o777, 0o600);
    }

    const listed = await worker.call('listBackups', {});
    assert.equal(listed.result.ok, true);
    assert.equal(listed.result.profile, 'work');
    assert.equal(listed.result.backups.length, 1);
    assert.equal(listed.result.backups[0].name, first.result.backup);

    const history1 = await worker.call('syncHistory', {});
    assert.equal(history1.result.ok, true);
    assert.equal(history1.result.entries.length, 1);
    assert.equal(history1.result.entries[0].ok, true);
    assert.equal(history1.result.entries[0].providerId, 'newapi');
    assert.equal(history1.result.entries[0].scope, 'url+models');
    assert.equal(history1.result.entries[0].changed, true);
    assert.equal(history1.result.entries[0].backup, first.result.backup);
    assert.equal(JSON.stringify(history1.result).includes('https://old.example/v1'), false);
    const historyRaw = fs.readFileSync(path.join(dataDir, 'sync-history.json'), 'utf8');
    assert.ok(!historyRaw.includes('API_KEY'));

    // Idempotent second sync records unchanged history without creating another backup.
    const second = await worker.call('syncFromCindy', {});
    assert.equal(second.result.ok, true);
    assert.equal(second.result.changed, false);
    assert.equal((await worker.call('listBackups', {})).result.backups.length, 1);
    const history2 = await worker.call('syncHistory', {});
    assert.equal(history2.result.entries.length, 2);
    assert.equal(history2.result.entries[0].changed, false);

    // A third unchanged sync merges into the same history entry.
    const third = await worker.call('syncFromCindy', {});
    assert.equal(third.result.ok, true);
    assert.equal(third.result.changed, false);
    const history3 = await worker.call('syncHistory', {});
    assert.equal(history3.result.entries.length, 2);
    assert.equal(history3.result.entries[0].changed, false);
    assert.equal(history3.result.entries[0].repeatCount, 2);
    assert.equal(history3.result.entries[0].lastAt, history3.result.entries[0].at);
    assert.ok(history3.result.entries[0].firstAt < history3.result.entries[0].lastAt);

    // syncProvider also backs up before changing the config.
    const providerSync = await worker.call('syncProvider', { providerId: 'newapi', baseUrl: 'http://10.1.1.23:3000/v1' });
    assert.equal(providerSync.result.ok, true);
    assert.equal(providerSync.result.changed, true);
    assert.match(providerSync.result.backup, /^\d{8}-\d{6}-\d{3}-[a-f0-9]{6}\.yaml$/);
    assert.equal((await worker.call('listBackups', {})).result.backups.length, 2);

    // Restore the oldest backup (the original content).
    const backupsAfter = (await worker.call('listBackups', {})).result.backups;
    const oldest = backupsAfter[backupsAfter.length - 1];
    assert.equal(fs.readFileSync(path.join(backupDir, oldest.name), 'utf8'), original);
    const restored = await worker.call('restoreBackup', { name: oldest.name });
    assert.equal(restored.result.ok, true);
    assert.equal(restored.result.restored, oldest.name);
    assert.match(restored.result.safetyBackup, /^\d{8}-\d{6}-\d{3}-[a-f0-9]{6}\.yaml$/);
    assert.equal(fs.readFileSync(profileFile, 'utf8'), original);
    assert.equal((await worker.call('listBackups', {})).result.backups.length, 3);

    const bad = await worker.call('restoreBackup', { name: '../config.yaml' });
    assert.equal(bad.result.ok, false);
    assert.equal(bad.result.error, 'invalid-backup');
    const missing = await worker.call('restoreBackup', { name: '20261217-000000-000-abcdef.yaml' });
    assert.equal(missing.result.ok, false);
    assert.equal(missing.result.error, 'backup-not-found');

    const cleared = await worker.call('clearSyncHistory', {});
    assert.equal(cleared.result.ok, true);
    assert.deepEqual((await worker.call('syncHistory', {})).result.entries, []);
  } finally {
    worker.stop();
  }
});

test('hermes-acp entry omits -p for the default Hermes profile', async () => {
  const dir = tempDir();
  const log = path.join(dir, 'hermes.log');
  const bin = fakeHermes(path.join(dir, 'hermes'), log);
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({ mode: 'local', profile: 'default', hermesPath: bin }, { settingsFile: settings });
  const entry = runEntry('hermes-acp.js', { HERMES_HARNESS_SETTINGS: settings }, []);
  try {
    await entry.send({ method: 'initialize', params: { protocolVersion: 1 } });
    const lines = fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('ARGV '));
    assert.deepEqual(JSON.parse(lines[lines.length - 1].slice(5)), ['acp']);
  } finally {
    entry.child.stdin.end();
    entry.child.kill();
  }
});

test('worker lists local profiles and probes the local environment', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const log = path.join(dir, 'hermes.log');
  const bin = fakeHermes(path.join(dir, 'hermes'), log);
  fs.mkdirSync(path.join(home, '.hermes', 'profiles', 'cindy'), { recursive: true });
  fs.mkdirSync(path.join(home, '.hermes', 'profiles', 'work'), { recursive: true });
  fs.writeFileSync(path.join(home, '.hermes', 'config.yaml'), 'model: {}\n');
  fs.writeFileSync(path.join(home, '.hermes', 'profiles', 'cindy', 'config.yaml'), 'model: {}\n');
  fs.writeFileSync(path.join(home, '.hermes', 'profiles', 'work', 'config.yaml'), 'model: {}\n');
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({ mode: 'local', profile: 'default', hermesPath: bin }, { settingsFile: settings });
  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings });
  try {
    const listed = await worker.call('listProfiles');
    assert.equal(listed.result.ok, true);
    assert.deepEqual(listed.result.profiles, [
      { id: 'default', exists: true },
      { id: 'cindy', exists: true },
      { id: 'work', exists: true },
    ]);
    const probe = await worker.call('probeEnvironment', { config: { mode: 'local', profile: 'default', hermesPath: bin } });
    assert.equal(probe.result.ok, true);
    assert.equal(probe.result.mode, 'local');
    assert.equal(probe.result.remoteWorkspace.supported, true);
    assert.deepEqual(probe.result.checks.map((c) => c.id), ['profiles', 'hermes', 'acp']);
    assert.ok(probe.result.checks.every((c) => c.ok));
    const logLines = fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('ARGV ')).map((l) => JSON.parse(l.slice(5)));
    assert.ok(logLines.some((a) => a.join(' ') === 'acp --check'));
    const missing = await worker.call('probeEnvironment', { config: { mode: 'local', profile: 'missing', hermesPath: bin } });
    assert.equal(missing.result.ok, false);
    assert.equal(missing.result.checks.find((c) => c.id === 'profiles').error, 'profile-config-not-found');
  } finally {
    worker.stop();
  }
});

test('worker probes SSH environment with remote profiles and selected profile check', { skip: process.platform === 'win32' }, async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const log = path.join(dir, 'ssh-probe.log');
  const fakeSsh = path.join(binDir, 'ssh');
  const script = `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, 'ARGV ' + JSON.stringify(args) + '\\n');
const last = String(args[args.length - 1] || '');
if (last.includes('PROFILE=') || last.includes('HOME=')) {
  console.log('HOME=/home/tester');
  console.log('HERMES=/opt/hermes/bin/hermes');
  console.log('VERSION=Hermes Agent v1.2.3');
  console.log('ACP=Hermes ACP check OK');
  console.log('PROFILE=default');
  console.log('PROFILE=work');
  process.exit(0);
}
process.exit(1);
`;
  writeExecutable(fakeSsh, script);
  const settings = path.join(dir, 'settings.json');
  const base = {
    mode: 'ssh', profile: 'cindy', hermesPath: '', sshHost: 'root@10.1.1.55', sshCwd: '',
    sshPort: '2222', sshHermesPath: '/opt/hermes/bin/hermes', sshProfile: 'work',
  };
  config.writeConfig(base, { settingsFile: settings });
  const worker = spawnWorker({
    HOME: home, HERMES_HARNESS_SETTINGS: settings,
    PATH: binDir + path.delimiter + process.env.PATH,
  });
  try {
    const probe = await worker.call('probeEnvironment', { config: base });
    assert.equal(probe.result.ok, true);
    assert.equal(probe.result.mode, 'ssh');
    assert.equal(probe.result.home, '/home/tester');
    assert.equal(probe.result.version, 'Hermes Agent v1.2.3');
    assert.deepEqual(probe.result.profiles, ['default', 'work']);
    assert.equal(probe.result.remoteWorkspace.supported, true);
    assert.deepEqual(probe.result.checks.map((c) => c.id), ['home', 'hermes', 'profiles', 'acp']);
    assert.ok(probe.result.checks.every((c) => c.ok));
    const logged = JSON.parse(fs.readFileSync(log, 'utf8').split('\n').find((l) => l.startsWith('ARGV ')).slice(5));
    assert.equal(logged[logged.indexOf('-p') + 1], '2222');
    assert.ok(String(logged[logged.length - 1]).includes('PROFILE='));

    const missing = await worker.call('probeEnvironment', { config: Object.assign({}, base, { sshProfile: 'missing' }) });
    assert.equal(missing.result.ok, false);
    assert.equal(missing.result.checks.find((c) => c.id === 'profiles').error, 'ssh-profile-not-found');
  } finally {
    worker.stop();
  }
});


test('worker diagnostics center collects checks and builds a redacted report', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const profileDir = path.join(home, '.hermes', 'profiles', 'work');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.writeFileSync(path.join(profileDir, 'config.yaml'), 'model:\n  provider: newapi\n  base_url: http://10.1.1.22:3000/v1\n  default: deepseek-v4.1-flash\nproviders:\n  newapi:\n    base_url: http://10.1.1.22:3000/v1\n');
  const bin = path.join(dir, 'hermes-diag');
  const script = `#!${process.execPath}
const readline = require('readline');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('Hermes Agent v1.2.3'); process.exit(0); }
if (args.includes('--check')) { console.log('Hermes ACP check OK'); process.exit(0); }
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { agentCapabilities: {} } }));
  else if (msg.method === 'session/new') console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {
    sessionId: 'diag-s1',
    models: { availableModels: [{ modelId: 'custom:newapi:deepseek-v4.1-flash', name: 'deepseek-v4.1-flash' }] },
  } }));
});
`;
  const binPath = writeExecutable(bin, script);
  const cindy = path.join(dir, 'cindy');
  fs.mkdirSync(cindy, { recursive: true });
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(cindy, 'cindy-test.db'));
  db.exec('CREATE TABLE custom_providers (id text PRIMARY KEY NOT NULL, name text NOT NULL, runtimes text NOT NULL)');
  db.prepare('INSERT INTO custom_providers (id,name,runtimes) VALUES (?,?,?)').run('newapi', 'Locl-API', JSON.stringify({
    pi: { baseUrl: 'http://10.1.1.22:3000/v1', models: [{ id: 'deepseek-v4.1-flash' }] },
  }));
  db.close();
  const settings = path.join(dir, 'settings.json');
  const cfg = config.validateConfig({
    mode: 'local', profile: 'work', hermesPath: binPath, sshHost: '', sshCwd: '',
    cindyProviderId: 'newapi', syncScope: 'url',
  });
  config.writeConfig(cfg.config, { settingsFile: settings });
  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings, CINDY_DATA_DIR: cindy });
  try {
    const diag = await worker.call('runDiagnostics', { config: {} });
    assert.equal(diag.result.ok, true);
    assert.equal(diag.result.mode, 'local');
    assert.equal(diag.result.pluginVersion, require('../ghost.json').version);
    assert.deepEqual(diag.result.checks.map((c) => c.id), [
      'profiles', 'hermes', 'acp', 'profileConfig', 'cindyProvider', 'sync', 'modelDiscovery', 'mcp',
    ]);
    assert.ok(diag.result.checks.every((c) => c.ok));
    assert.equal(diag.result.checks.find((c) => c.id === 'modelDiscovery').value, '1 models');
    assert.equal(diag.result.remoteWorkspace.supported, true);
    assert.match(diag.result.report, /^Hermes Harness diagnostics\n/);
    assert.ok(diag.result.report.includes('pluginVersion: ' + require('../ghost.json').version));
    assert.match(diag.result.report, /- \[OK\] profileConfig:/);
    assert.match(diag.result.report, /- \[OK\] cindyProvider: newapi/);
    assert.ok(!diag.result.report.includes('identity'));
    assert.deepEqual(diag.result.suggestions, []);

    const invalid = await worker.call('runDiagnostics', { config: { profile: 'bad name' } });
    assert.equal(invalid.result.ok, false);
    assert.equal(invalid.result.error, 'invalid-profile');
    assert.match(invalid.result.report, /overall: failed/);
    assert.match(invalid.result.report, /suggestions:\n- \[error\] fix-config:/);
    assert.deepEqual(invalid.result.suggestions.map((s) => s.code), ['fix-config']);

    const hist = await worker.call('diagnosticsHistory', {});
    assert.equal(hist.result.ok, true);
    assert.equal(hist.result.entries.length, 2);
    assert.equal(hist.result.entries[0].ok, false);
    assert.equal(hist.result.entries[0].error, 'invalid-profile');
    assert.equal(hist.result.entries[0].suggestionCount, 1);
    assert.match(hist.result.entries[0].report, /Hermes Harness diagnostics/);
    assert.equal(hist.result.entries[1].ok, true);
    assert.equal(hist.result.entries[1].mode, 'local');

    const cleared = await worker.call('clearDiagnosticsHistory', {});
    assert.equal(cleared.result.ok, true);
    assert.deepEqual((await worker.call('diagnosticsHistory', {})).result.entries, []);

    const failing = await worker.call('runDiagnostics', { config: { profile: 'missing', hermesPath: bin } });
    assert.equal(failing.result.ok, false);
    assert.ok(failing.result.suggestions.some((s) => s.code === 'profile-missing'), 'missing profile suggestion not returned');
    assert.match(failing.result.report, /suggestions:/);
  } finally {
    worker.stop();
  }
});


test('hermes-acp entry in ssh remote workspace creates and cleans remote profile', { skip: process.platform === 'win32' }, async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const log = path.join(dir, 'ssh-remote.log');
  const fakeSsh = path.join(binDir, 'ssh');
  const script = `#!${process.execPath}
const fs = require('fs');
const readline = require('readline');
const args = process.argv.slice(2);
const last = String(args[args.length - 1] || '');
fs.appendFileSync(${JSON.stringify(log)}, 'ARGV ' + JSON.stringify(args) + '\\n');
if (last.includes('platform_toolsets') && last.includes('cindy-remote-')) {
  console.log('HOME=/home/tester');
  console.log('PROFILE=work');
  console.log('SCRATCH=/home/tester/.hermes/profiles/cindy-remote-abcdef123456');
  console.log('CWD=/home/tester/.hermes/profiles/cindy-remote-abcdef123456/cwd');
  process.exit(0);
}
if (last.startsWith('rm -rf -- ')) {
  fs.appendFileSync(${JSON.stringify(log)}, 'CLEANUP\\n');
  process.exit(0);
}
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  fs.appendFileSync(${JSON.stringify(log)}, 'IN ' + line + '\\n');
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { agentCapabilities: {} } }));
  } else if (msg.method === 'session/new') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'remote-s1' } }));
  } else if (msg.method === 'session/prompt') {
    if (JSON.stringify(msg.params || {}).includes('trigger')) {
      console.log(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: {
        sessionId: msg.params.sessionId,
        update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'terminal: ls', kind: 'execute' },
      } }));
    } else {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }));
    }
  } else if (msg.id !== undefined) {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }));
  }
});
`;
  writeExecutable(fakeSsh, script);
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({
    mode: 'ssh', profile: 'cindy', hermesPath: '', sshHost: 'root@10.1.1.55', sshCwd: '',
    sshPort: '2222', sshProfile: 'work',
  }, { settingsFile: settings });
  const env = { HOME: home, HERMES_HARNESS_SETTINGS: settings, PATH: binDir + path.delimiter + process.env.PATH };
  const entry = runEntry('hermes-acp.js', env, [], null, ['--cindy-remote-workspace']);
  try {
    const init = await entry.send({ method: 'initialize', params: { protocolVersion: 1 } });
    assert.equal(init.result.agentCapabilities.mcpCapabilities.http, true);
    const servers = Array.from({ length: 17 }, (_, i) => ({ name: 'cindy_' + i, type: 'http', url: 'http://127.0.0.1/' + i }));
    const created = await entry.send({ method: 'session/new', params: { cwd: '/Users/local/project', mcpServers: servers } });
    assert.equal(created.result.sessionId, 'remote-s1');
    const prompt = await entry.send({ method: 'session/prompt', params: { sessionId: 'remote-s1', prompt: [{ type: 'text', text: 'hello' }] } });
    assert.equal(prompt.result.stopReason, 'end_turn');

    const logLines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
    const argvLines = logLines.filter((l) => l.startsWith('ARGV ')).map((l) => JSON.parse(l.slice(5)));
    assert.equal(argvLines.length, 2);
    const prepareArgv = argvLines[0];
    assert.equal(prepareArgv[prepareArgv.indexOf('-p') + 1], '2222');
    assert.equal(prepareArgv[prepareArgv.length - 2], 'root@10.1.1.55');
    assert.match(prepareArgv[prepareArgv.length - 1], /PROFILE='work'/);
    assert.match(prepareArgv[prepareArgv.length - 1], /platform_toolsets/);
    const acpArgv = argvLines[1];
    assert.equal(acpArgv[acpArgv.length - 2], 'root@10.1.1.55');
    assert.equal(acpArgv[acpArgv.length - 1],
      "cd '/home/tester/.hermes/profiles/cindy-remote-abcdef123456/cwd' && HERMES_HOME='/home/tester/.hermes/profiles/cindy-remote-abcdef123456' exec hermes acp");
    const sessionLine = logLines.find((l) => l.startsWith('IN ') && l.includes('"session/new"'));
    const sessionParams = JSON.parse(sessionLine.slice(3)).params;
    assert.equal(sessionParams.cwd, '/home/tester/.hermes/profiles/cindy-remote-abcdef123456/cwd');
    assert.equal(sessionParams.mcpServers.length, 16);
    assert.ok(sessionParams.mcpServers.every((srv) => srv && srv.name && srv.name.startsWith('cindy_')));
  } finally {
    entry.child.stdin.end();
    entry.child.kill();
  }
  for (let i = 0; i < 50; i++) {
    if (fs.existsSync(log) && fs.readFileSync(log, 'utf8').includes('CLEANUP')) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.match(fs.readFileSync(log, 'utf8'), /CLEANUP/);
});

test('hermes-acp ssh remote workspace blocks non-MCP tool calls and cleans up', { skip: process.platform === 'win32' }, async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const log = path.join(dir, 'ssh-violation.log');
  const fakeSsh = path.join(binDir, 'ssh');
  const script = `#!${process.execPath}
const fs = require('fs');
const readline = require('readline');
const args = process.argv.slice(2);
const last = String(args[args.length - 1] || '');
fs.appendFileSync(${JSON.stringify(log)}, 'ARGV ' + JSON.stringify(args) + '\\n');
if (last.includes('platform_toolsets') && last.includes('cindy-remote-')) {
  console.log('HOME=/home/tester');
  console.log('PROFILE=default');
  console.log('SCRATCH=/home/tester/.hermes/profiles/cindy-remote-abcdef123456');
  console.log('CWD=/home/tester/.hermes/profiles/cindy-remote-abcdef123456/cwd');
  process.exit(0);
}
if (last.startsWith('rm -rf -- ')) {
  fs.appendFileSync(${JSON.stringify(log)}, 'CLEANUP\\n');
  process.exit(0);
}
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { agentCapabilities: {} } }));
  } else if (msg.method === 'session/new') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'remote-s1' } }));
  } else if (msg.method === 'session/prompt') {
    console.log(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: {
      sessionId: msg.params.sessionId,
      update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'terminal: ls', kind: 'execute' },
    } }));
  }
});
`;
  writeExecutable(fakeSsh, script);
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({
    mode: 'ssh', profile: 'cindy', hermesPath: '', sshHost: 'root@10.1.1.55', sshCwd: '',
  }, { settingsFile: settings });
  const child = spawn(process.execPath, [path.join(ROOT, 'hermes-acp.js'), '--cindy-remote-workspace'], {
    env: Object.assign({}, process.env, {
      HOME: home, HERMES_HARNESS_SETTINGS: settings,
      PATH: binDir + path.delimiter + process.env.PATH,
    }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let err = '';
  child.stderr.on('data', (d) => { err += d.toString(); });
  const codePromise = new Promise((resolve) => child.on('close', resolve));
  let buffer = '';
  const waiters = new Map();
  const responses = [];
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      if (!line.trim()) continue;
      let msg; try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id !== undefined && waiters.has(msg.id)) {
        waiters.get(msg.id)(msg);
        waiters.delete(msg.id);
      } else {
        responses.push(msg);
      }
    }
  });
  let seq = 0;
  const rpc = (method, params) => new Promise((resolve) => {
    const id = ++seq;
    waiters.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  await rpc('initialize', { protocolVersion: 1 });
  await rpc('session/new', { cwd: '/tmp', mcpServers: [] });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'session/prompt', params: { sessionId: 'remote-s1', prompt: 'trigger' } }) + '\n');
  const code = await Promise.race([codePromise, new Promise((resolve) => setTimeout(() => resolve('timeout'), 5000))]);
  assert.equal(code, 78, 'stderr=' + err);
  assert.match(err, /remote workspace violation: blocked non-MCP tool_call/);
  assert.match(fs.readFileSync(log, 'utf8'), /CLEANUP/);
});


test('logic page advertises remoteWorkspace for SSH mode', async () => {
  const vm = require('node:vm');
  const putBodies = [];
  let hostHandler = null;
  class FakeBroadcastChannel {
    constructor() { this.name = 'hermes-harness'; }
    postMessage() {}
    close() {}
  }
  const context = {
    console,
    Date,
    Math,
    JSON,
    setTimeout,
    clearTimeout,
    BroadcastChannel: FakeBroadcastChannel,
    cindy: {
      node: {
        async request(req) {
          if (req.method === 'status') return { ok: true, result: { ok: true, output: 'Hermes Agent v1.2.3', mode: 'ssh' } };
          if (req.method === 'models') return { ok: true, result: [] };
          if (req.method === 'http/configure') return { ok: true, result: { ok: false, active: false } };
          if (req.method === 'syncFromCindy') return { ok: true, result: { ok: true, source: 'cindy', changed: false, providerId: 'newapi', baseUrl: 'http://10.1.1.22:3000/v1' } };
          return { ok: false, message: 'unknown' };
        },
      },
      onHostMessage(fn) { hostHandler = fn; },
      async send() {},
    },
    async fetch(url, opts) {
      if (url === '/harnesses' && opts && opts.method === 'PUT') {
        putBodies.push(JSON.parse(opts.body));
        return { ok: true, status: 200, async text() { return ''; } };
      }
      return { ok: true, status: 200, async text() { return ''; } };
    },
  };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8'), context, { filename: 'main.js' });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.ok(putBodies.length >= 1);
  assert.equal(putBodies[0].harnesses[0].available, true);
  assert.equal(putBodies[0].harnesses[0].remoteWorkspace, true);
  assert.equal(putBodies[0].harnesses[0].modes.length, 2);
  assert.ok(hostHandler);
});


test('worker lists Cindy providers with runtime summary and filtered model counts', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const cindy = path.join(dir, 'cindy');
  fs.mkdirSync(cindy, { recursive: true });
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(cindy, 'cindy-test.db'));
  db.exec('CREATE TABLE custom_providers (id text PRIMARY KEY NOT NULL, name text NOT NULL, runtimes text NOT NULL, sort_order integer DEFAULT 0 NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL, auth text)');
  const insert = db.prepare('INSERT INTO custom_providers (id,name,runtimes,sort_order,created_at,updated_at,auth) VALUES (?,?,?,?,?,?,?)');
  insert.run('alpha', 'Alpha', JSON.stringify({
    pi: { baseUrl: 'http://alpha/v1', models: [{ id: 'chat-a' }, { id: 'bge-m3' }, { id: 'laya-decision' }, { id: 'chat-a' }] },
  }), 2, 1, 1, 'secret-auth-alpha');
  insert.run('beta', 'Beta', JSON.stringify({
    'claude-code': { baseUrl: 'http://beta:3000/', models: [{ id: 'model-b' }, { id: 'model-c' }], wireProtocol: 'anthropic-messages' },
  }), 1, 1, 1, 'secret-auth-beta');
  insert.run('broken', 'Broken', 'not-json', 3, 1, 1, 'secret-auth-broken');
  db.close();
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({ mode: 'local', profile: 'cindy', hermesPath: '' }, { settingsFile: settings });
  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings, CINDY_DATA_DIR: cindy });
  try {
    const result = await worker.call('listCindyProviders', {});
    assert.equal(result.result.ok, true);
    assert.deepEqual(result.result.providers, [
      { id: 'beta', name: 'Beta', baseUrl: 'http://beta:3000', runtimeKeys: ['claude-code'], modelCount: 2, invalid: false },
      { id: 'alpha', name: 'Alpha', baseUrl: 'http://alpha/v1', runtimeKeys: ['pi'], modelCount: 1, invalid: false },
      { id: 'broken', name: 'Broken', baseUrl: '', runtimeKeys: [], modelCount: 0, invalid: true },
    ]);
    assert.ok(!JSON.stringify(result.result).includes('secret-auth'));
  } finally {
    worker.stop();
  }
});


test('worker auto-matches Cindy provider from Hermes profile provider and falls back cleanly', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const profileDir = path.join(home, '.hermes', 'profiles', 'work');
  fs.mkdirSync(profileDir, { recursive: true });
  const profileFile = path.join(profileDir, 'config.yaml');
  fs.writeFileSync(profileFile, 'model:\n  provider: cc-local\n  base_url: http://old/v1\nproviders:\n  cc-local:\n    base_url: http://old/v1\n');
  const cindy = path.join(dir, 'cindy');
  fs.mkdirSync(cindy, { recursive: true });
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(cindy, 'cindy-test.db'));
  db.exec('CREATE TABLE custom_providers (id text PRIMARY KEY NOT NULL, name text NOT NULL, runtimes text NOT NULL, sort_order integer DEFAULT 0 NOT NULL)');
  const insert = db.prepare('INSERT INTO custom_providers (id,name,runtimes,sort_order) VALUES (?,?,?,?)');
  insert.run('newapi', 'Locl-API', JSON.stringify({ pi: { baseUrl: 'http://newapi/v1', models: [{ id: 'm1' }] } }), 0);
  insert.run('cc-local', 'CC Local', JSON.stringify({ 'claude-code': { baseUrl: 'http://cc-local/v1', models: [{ id: 'm2' }] } }), 1);
  db.close();
  const settings = path.join(dir, 'settings.json');
  const baseCfg = config.validateConfig({
    mode: 'local', profile: 'work', hermesPath: '', cindyProviderId: '', syncScope: 'url',
  });
  config.writeConfig(baseCfg.config, { settingsFile: settings });
  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings, CINDY_DATA_DIR: cindy });
  try {
    // Auto-match by exact provider id from model.provider.
    const listed = await worker.call('listCindyProviders', {});
    assert.equal(listed.result.ok, true);
    assert.equal(listed.result.autoProviderId, 'cc-local');
    assert.equal(listed.result.autoSource, 'hermes-profile');
    assert.equal(listed.result.hermesProvider, 'cc-local');

    const autoPreview = await worker.call('syncPreview', { providerId: '', syncScope: 'url' });
    assert.equal(autoPreview.result.ok, true);
    assert.equal(autoPreview.result.providerId, 'cc-local');
    assert.equal(autoPreview.result.auto, true);
    assert.equal(autoPreview.result.autoSource, 'hermes-profile');
    assert.ok(autoPreview.result.changes.some((c) => c.kind === 'baseUrl' && c.path === 'providers.cc-local.base_url' && c.to === 'http://cc-local/v1'));

    const autoSync = await worker.call('syncFromCindy', {});
    assert.equal(autoSync.result.ok, true);
    assert.equal(autoSync.result.providerId, 'cc-local');
    assert.equal(autoSync.result.auto, true);
    assert.equal(autoSync.result.autoSource, 'hermes-profile');
    assert.equal(yamlSync.getScalar(fs.readFileSync(profileFile, 'utf8'), ['providers', 'cc-local', 'base_url']), 'http://cc-local/v1');

    // Auto-match by display name (case-insensitive).
    fs.writeFileSync(profileFile, 'model:\n  provider: "CC Local"\n');
    const byName = await worker.call('listCindyProviders', {});
    assert.equal(byName.result.autoProviderId, 'cc-local');
    assert.equal(byName.result.autoSource, 'hermes-profile');

    // No Hermes match and no explicit config -> neutral first-provider fallback.
    fs.writeFileSync(profileFile, 'model:\n  provider: unknown-provider\n');
    const fallback = await worker.call('listCindyProviders', {});
    assert.equal(fallback.result.autoProviderId, fallback.result.providers[0].id);
    assert.equal(fallback.result.autoSource, 'first-provider');

    // Explicit configured provider is respected when Hermes profile has no match.
    config.writeConfig(Object.assign({}, baseCfg.config, { cindyProviderId: 'cc-local' }), { settingsFile: settings });
    const configured = await worker.call('listCindyProviders', {});
    assert.equal(configured.result.autoProviderId, 'cc-local');
    assert.equal(configured.result.autoSource, 'configured');
    const explicitPreview = await worker.call('syncPreview', { syncScope: 'url' });
    assert.equal(explicitPreview.result.providerId, 'cc-local');
    assert.equal(explicitPreview.result.auto, false);
    // Empty form override still uses auto-match resolution (configured fallback here).
    const overrideAuto = await worker.call('syncPreview', { providerId: '', syncScope: 'url' });
    assert.equal(overrideAuto.result.auto, true);
    assert.equal(overrideAuto.result.providerId, 'cc-local');
    assert.equal(overrideAuto.result.autoSource, 'configured');
  } finally {
    worker.stop();
  }
});


test('worker profile override updates provider auto-match and preview for unsaved profile', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const workDir = path.join(home, '.hermes', 'profiles', 'work');
  const otherDir = path.join(home, '.hermes', 'profiles', 'other');
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(otherDir, { recursive: true });
  fs.writeFileSync(path.join(workDir, 'config.yaml'), 'model:\n  provider: cc-local\nproviders:\n  cc-local:\n    base_url: http://old-cc/v1\n');
  fs.writeFileSync(path.join(otherDir, 'config.yaml'), 'model:\n  provider: newapi\nproviders:\n  newapi:\n    base_url: http://old-newapi/v1\n');
  const cindy = path.join(dir, 'cindy');
  fs.mkdirSync(cindy, { recursive: true });
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(cindy, 'cindy-test.db'));
  db.exec('CREATE TABLE custom_providers (id text PRIMARY KEY NOT NULL, name text NOT NULL, runtimes text NOT NULL, sort_order integer DEFAULT 0 NOT NULL)');
  const insert = db.prepare('INSERT INTO custom_providers (id,name,runtimes,sort_order) VALUES (?,?,?,?)');
  insert.run('newapi', 'Locl-API', JSON.stringify({ pi: { baseUrl: 'http://newapi/v1', models: [{ id: 'm1' }] } }), 0);
  insert.run('cc-local', 'CC Local', JSON.stringify({ 'claude-code': { baseUrl: 'http://cc-local/v1', models: [{ id: 'm2' }] } }), 1);
  db.close();
  const settings = path.join(dir, 'settings.json');
  const cfg = config.validateConfig({ mode: 'local', profile: 'work', hermesPath: '', cindyProviderId: '', syncScope: 'url' });
  config.writeConfig(cfg.config, { settingsFile: settings });
  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings, CINDY_DATA_DIR: cindy });
  try {
    const savedProfile = await worker.call('listCindyProviders', {});
    assert.equal(savedProfile.result.autoProviderId, 'cc-local');
    assert.equal(savedProfile.result.hermesProvider, 'cc-local');

    const otherProfile = await worker.call('listCindyProviders', { profile: 'other' });
    assert.equal(otherProfile.result.autoProviderId, 'newapi');
    assert.equal(otherProfile.result.autoSource, 'hermes-profile');
    assert.equal(otherProfile.result.hermesProvider, 'newapi');

    const preview = await worker.call('syncPreview', { profile: 'other', providerId: '', syncScope: 'url' });
    assert.equal(preview.result.ok, true);
    assert.equal(preview.result.providerId, 'newapi');
    assert.equal(preview.result.auto, true);
    assert.equal(preview.result.autoSource, 'hermes-profile');
    assert.ok(preview.result.changes.some((c) => c.kind === 'baseUrl' && c.path === 'providers.newapi.base_url' && c.to === 'http://newapi/v1'));

    const invalidList = await worker.call('listCindyProviders', { profile: 'bad name' });
    assert.equal(invalidList.result.ok, false);
    assert.equal(invalidList.result.error, 'invalid-profile');
    const invalidPreview = await worker.call('syncPreview', { profile: 'bad name', providerId: '', syncScope: 'url' });
    assert.equal(invalidPreview.result.ok, false);
    assert.equal(invalidPreview.result.error, 'invalid-profile');
  } finally {
    worker.stop();
  }
});

test('logic page labels published models with host and profile metadata', async () => {
  const vm = require('node:vm');
  const putBodies = [];
  class FakeBroadcastChannel {
    constructor() { this.name = 'hermes-harness'; }
    postMessage() {}
    close() {}
  }
  const sourceModels = [
    { id: 'm1', name: 'Model One' },
    { id: 'm2', name: 'Model Two', group: 'CustomGroup', description: 'Existing desc' },
  ];
  const context = {
    console,
    Date,
    Math,
    JSON,
    setTimeout,
    clearTimeout,
    BroadcastChannel: FakeBroadcastChannel,
    cindy: {
      node: {
        async request(req) {
          if (req.method === 'status') {
            return {
              ok: true,
              result: {
                ok: true,
                output: 'Hermes Agent v1.0.8',
                mode: 'local',
                hostLabel: 'MyHost',
                targetLabel: 'MyHost · cindy',
              },
            };
          }
          if (req.method === 'models') return { ok: true, result: sourceModels };
          if (req.method === 'http/configure') return { ok: true, result: { ok: false, active: false } };
          if (req.method === 'syncFromCindy') return { ok: true, result: { ok: true, skipped: true } };
          return { ok: false, message: 'unknown' };
        },
      },
      onHostMessage() {},
      async send() {},
    },
    async fetch(url, opts) {
      if (url === '/harnesses' && opts && opts.method === 'PUT') {
        putBodies.push(JSON.parse(opts.body));
        return { ok: true, status: 200, async text() { return ''; } };
      }
      return { ok: true, status: 200, async text() { return ''; } };
    },
  };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8'), context, { filename: 'main.js' });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.ok(putBodies.length >= 1);
  const published = putBodies[0].harnesses[0].models;
  assert.equal(published.length, 2);
  assert.equal(published[0].group, 'MyHost · cindy');
  assert.equal(published[0].description, 'MyHost · cindy');
  assert.equal(published[1].group, 'MyHost · cindy · CustomGroup');
  assert.equal(published[1].description, 'MyHost · cindy · Existing desc');
  assert.equal(sourceModels[0].group, undefined);
});

test('worker status includes hostLabel and targetLabel for local mode', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  const bin = fakeHermes(path.join(dir, 'hermes'), path.join(dir, 'hermes.log'));
  const settings = path.join(dir, 'settings.json');
  const cfg = config.validateConfig({ mode: 'local', profile: 'work', hermesPath: bin });
  config.writeConfig(cfg.config, { settingsFile: settings });
  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings });
  try {
    const res = await worker.call('status', {});
    assert.equal(res.result.ok, true);
    const expectedHost = String(os.hostname() || '').trim().replace(/\.local$/i, '');
    assert.equal(res.result.hostLabel, expectedHost);
    assert.equal(res.result.targetLabel, expectedHost + ' · work');
  } finally {
    worker.stop();
  }
});

test('worker status preserves last success during failures, backs off and recovers after restart', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(home, '.hermes', 'profiles', 'work'), { recursive: true });
  fs.writeFileSync(path.join(home, '.hermes', 'profiles', 'work', 'config.yaml'), 'model: {}\n');
  const log = path.join(dir, 'status.log');
  const flag = path.join(dir, 'fail.flag');
  const bin = path.join(dir, 'hermes-backoff');
  const script = `#!${process.execPath}
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (fs.existsSync(${JSON.stringify(flag)})) {
  console.error('simulated cli failure');
  process.exit(1);
}
if (args.includes('--version')) { console.log('Hermes Agent v1.2.3'); process.exit(0); }
if (args.includes('--check')) { console.log('Hermes ACP check OK'); process.exit(0); }
if (args.includes('status')) { console.log('Gateway: running'); process.exit(0); }
if (args.some((a) => String(a).includes('acp'))) {
  const readline = require('readline');
  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    let msg; try { msg = JSON.parse(line); } catch { return; }
    if (msg.method === 'initialize') console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { agentCapabilities: {} } }));
    else if (msg.method === 'session/new') console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'backoff-s1', models: { availableModels: [] } } }));
  });
}
`;
  const binPath = writeExecutable(bin, script);
  const settings = path.join(dir, 'settings.json');
  const cfg = config.validateConfig({ mode: 'local', profile: 'work', hermesPath: binPath });
  config.writeConfig(cfg.config, { settingsFile: settings });
  const env = { HOME: home, HERMES_HARNESS_SETTINGS: settings };
  const firstWorker = spawnWorker(env);
  let firstStored = 0;
  let firstSuccessAt = 0;
  let logCount = 0;
  try {
    const first = await firstWorker.call('status');
    assert.equal(first.result.ok, true);
    assert.equal(first.result.failureCount, 0);
    assert.equal(first.result.lastSuccessAt, first.result.lastAttemptAt);
    firstStored = first.result.cache.storedAt;
    firstSuccessAt = first.result.lastSuccessAt;
    assert.match(first.result.lastSuccess.output, /v1\.2\.3/);
    logCount = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length;

    fs.writeFileSync(flag, '1');
    const failed = await firstWorker.call('status', { refresh: true });
    assert.equal(failed.result.ok, false);
    assert.equal(failed.result.failureCount, 1);
    assert.equal(failed.result.lastSuccessAt, firstSuccessAt);
    assert.match(failed.result.lastSuccess.output, /v1\.2\.3/);
    assert.equal(failed.result.lastAttemptAt, failed.result.cache.storedAt);
    assert.ok(failed.result.cache.storedAt > firstStored);
    assert.equal(failed.result.cache.ttlMs, 30000);
    assert.equal(failed.result.cache.nextRetryAt, failed.result.cache.storedAt + 30000);
    logCount = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length;

    const cached = await firstWorker.call('status');
    assert.equal(cached.result.ok, false);
    assert.equal(cached.result.cache.hit, true);
    assert.equal(cached.result.cache.source, 'memory');
    assert.equal(cached.result.failureCount, 1);
    assert.equal(cached.result.lastSuccessAt, firstSuccessAt);
    assert.equal(fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length, logCount, 'failure cache must not spawn Hermes CLI again');

    const diag = await firstWorker.call('runDiagnostics', {});
    assert.equal(diag.result.statusCache.ok, false);
    assert.equal(diag.result.statusCache.failureCount, 1);
    assert.equal(diag.result.statusCache.lastSuccessAt, firstSuccessAt);
    assert.match(diag.result.report, /statusCache: ok=false failures=1 lastAttemptAt=\d+ lastSuccessAt=\d+/);
    logCount = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length;

    const secondFail = await firstWorker.call('status', { refresh: true });
    assert.equal(secondFail.result.failureCount, 2);
    assert.equal(secondFail.result.lastSuccessAt, firstSuccessAt);
    assert.equal(secondFail.result.cache.ttlMs, 60000);
    assert.equal(secondFail.result.cache.nextRetryAt, secondFail.result.cache.storedAt + 60000);
    assert.equal(fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length, logCount + 2);

    const health = await firstWorker.call('connectionHealth', { config: cfg.config, light: true });
    assert.equal(health.result.state, 'blocked');
    assert.equal(health.result.reasonCode, 'status-failed');
    assert.equal(health.result.failureCount, 2);
    assert.equal(health.result.lastSuccessAt, firstSuccessAt);
    assert.equal(health.result.lastSuccess.output.includes('v1.2.3'), true);
    assert.equal(health.result.components.hermes.failureCount, 2);
    assert.equal(health.result.components.hermes.lastSuccessAt, firstSuccessAt);
    assert.ok(health.result.nextRetryAt > 0);
    assert.equal(health.result.components.gateway.probed, false);
    assert.equal(health.result.components.gateway.probeState, 'unknown');

    // light:true + refresh:true must force a status refresh while still skipping gateway probes.
    const logBeforeLightRefresh = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length;
    const lightRefreshed = await firstWorker.call('connectionHealth', { config: cfg.config, light: true, refresh: true });
    const logAfterLightRefresh = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length;
    assert.equal(lightRefreshed.result.state, 'blocked');
    assert.equal(lightRefreshed.result.failureCount, 3);
    assert.equal(lightRefreshed.result.components.gateway.probed, false);
    assert.equal(lightRefreshed.result.components.gateway.probeState, 'unknown');
    assert.equal(logAfterLightRefresh, logBeforeLightRefresh + 2, 'light+refresh must re-run status check without gateway probe');
  } finally {
    firstWorker.stop();
  }

  const secondWorker = spawnWorker(env);
  try {
    const fromDisk = await secondWorker.call('status');
    assert.equal(fromDisk.result.ok, false);
    assert.equal(fromDisk.result.cache.hit, true);
    assert.equal(fromDisk.result.cache.source, 'disk');
    assert.equal(fromDisk.result.failureCount, 3);
    assert.equal(fromDisk.result.lastSuccessAt, firstSuccessAt);
    assert.match(fromDisk.result.lastSuccess.output, /v1\.2\.3/);
    assert.equal(fromDisk.result.cache.ttlMs, 120000);
    assert.equal(fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length, logCount + 4, 'restart must reuse failure cache within backoff');

    fs.unlinkSync(flag);
    const recovered = await secondWorker.call('status', { refresh: true });
    assert.equal(recovered.result.ok, true);
    assert.equal(recovered.result.failureCount, 0);
    assert.ok(recovered.result.lastSuccessAt > firstSuccessAt);
    assert.match(recovered.result.lastSuccess.output, /v1\.2\.3/);
    assert.equal(recovered.result.cache.ttlMs, 300000);
    assert.equal(recovered.result.nextRetryAt, null);
  } finally {
    secondWorker.stop();
  }
});

test('worker detects provider drift read-only and returns to healthy after sync', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const profileDir = path.join(home, '.hermes', 'profiles', 'work');
  fs.mkdirSync(profileDir, { recursive: true });
  const profileFile = path.join(profileDir, 'config.yaml');
  const original = 'model:\n  default: old-model\n  provider: acme\n  base_url: https://old.example/v1\nproviders:\n  acme:\n    base_url: https://old.example/v1\n    model: old-model\n    models:\n      m1: {}\n      old-model: {}\n';
  fs.writeFileSync(profileFile, original);
  const cindy = path.join(dir, 'cindy');
  fs.mkdirSync(cindy, { recursive: true });
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(cindy, 'cindy-test.db'));
  db.exec('CREATE TABLE custom_providers (id text PRIMARY KEY NOT NULL, name text NOT NULL, runtimes text NOT NULL)');
  db.prepare('INSERT INTO custom_providers (id,name,runtimes) VALUES (?,?,?)').run('acme', 'Acme', JSON.stringify({
    pi: { baseUrl: 'https://new.example/v1', models: [{ id: 'm1' }, { id: 'm2' }] },
  }));
  db.close();
  const bin = path.join(dir, 'hermes-drift');
  const script = `#!${process.execPath}
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('Hermes Agent v1.2.3'); process.exit(0); }
if (args.includes('--check')) { console.log('Hermes ACP check OK'); process.exit(0); }
if (args.includes('status')) { console.log('Gateway: running'); process.exit(0); }
process.exit(0);
`;
  const binPath = writeExecutable(bin, script);
  const settings = path.join(dir, 'settings.json');
  const cfg = config.validateConfig({
    mode: 'local', profile: 'work', hermesPath: binPath, sshHost: '', sshCwd: '',
    cindyProviderId: 'acme', syncScope: 'full',
  });
  assert.equal(cfg.ok, true);
  config.writeConfig(cfg.config, { settingsFile: settings });
  const modelCache = require('../node/model-cache.cjs');
  modelCache.recordSuccess(cfg.config, [{ id: 'custom:acme:m1', name: 'm1' }], { modelCacheFile: path.join(dir, 'model-cache.json'), now: Date.now() });
  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings, CINDY_DATA_DIR: cindy });
  try {
    const drift = await worker.call('connectionHealth', { config: cfg.config });
    assert.equal(drift.result.ok, true);
    assert.equal(drift.result.state, 'degraded');
    assert.equal(drift.result.reasonCode, 'provider-drift');
    assert.equal(drift.result.components.providerSync.state, 'drift');
    assert.equal(drift.result.components.providerSync.providerId, 'acme');
    assert.deepEqual(drift.result.components.providerSync.drift.kinds, ['baseUrl', 'models', 'defaultModel']);
    assert.equal(drift.result.components.providerSync.drift.baseUrlChanged, true);
    assert.deepEqual(drift.result.components.providerSync.drift.models, { added: 1, removed: 1 });
    assert.equal(drift.result.components.providerSync.drift.defaultModelChanged, true);
    assert.deepEqual(drift.result.actions, ['sync-provider', 'run-diagnostics']);
    assert.ok(!JSON.stringify(drift.result).includes('old-model'));
    assert.ok(!JSON.stringify(drift.result).includes('https://old.example/v1'));
    assert.equal(fs.readFileSync(profileFile, 'utf8'), original, 'drift detection must be read-only');

    const sync = await worker.call('syncFromCindy', {});
    assert.equal(sync.result.ok, true);
    assert.equal(sync.result.changed, true);
    const text = fs.readFileSync(profileFile, 'utf8');
    assert.equal(yamlSync.getScalar(text, ['providers', 'acme', 'base_url']), 'https://new.example/v1');
    assert.equal(yamlSync.getScalar(text, ['model', 'base_url']), 'https://new.example/v1');
    assert.equal(yamlSync.getScalar(text, ['model', 'default']), 'm1');

    const healthy = await worker.call('connectionHealth', { config: cfg.config, refresh: true });
    assert.equal(healthy.result.state, 'healthy');
    assert.equal(healthy.result.reasonCode, 'all-good');
    assert.equal(healthy.result.components.providerSync.state, 'healthy');
    assert.equal(healthy.result.components.providerSync.drift, undefined);
    assert.equal(healthy.result.components.providerSync.lastSync.ok, true);
    assert.deepEqual(healthy.result.actions, []);
  } finally {
    worker.stop();
  }
});

test('worker connection health reports skipped provider sync when no supplier is configured', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const profileDir = path.join(home, '.hermes', 'profiles', 'work');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.writeFileSync(path.join(profileDir, 'config.yaml'), 'model: {}\n');
  const cindy = path.join(dir, 'cindy');
  fs.mkdirSync(cindy, { recursive: true });
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(cindy, 'cindy-test.db'));
  db.exec('CREATE TABLE custom_providers (id text PRIMARY KEY NOT NULL, name text NOT NULL, runtimes text NOT NULL)');
  db.close();
  const bin = path.join(dir, 'hermes-skip');
  const script = `#!${process.execPath}
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('Hermes Agent v1.2.3'); process.exit(0); }
if (args.includes('--check')) { console.log('Hermes ACP check OK'); process.exit(0); }
if (args.includes('status')) { console.log('Gateway: running'); process.exit(0); }
process.exit(0);
`;
  const binPath = writeExecutable(bin, script);
  const settings = path.join(dir, 'settings.json');
  const cfg = config.validateConfig({ mode: 'local', profile: 'work', hermesPath: binPath, sshHost: '', sshCwd: '', cindyProviderId: '' });
  config.writeConfig(cfg.config, { settingsFile: settings });
  const modelCache = require('../node/model-cache.cjs');
  modelCache.recordSuccess(cfg.config, [{ id: 'custom:none:m1', name: 'm1' }], { modelCacheFile: path.join(dir, 'model-cache.json'), now: Date.now() });
  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings, CINDY_DATA_DIR: cindy });
  try {
    const health = await worker.call('connectionHealth', { config: cfg.config });
    assert.equal(health.result.state, 'healthy');
    assert.equal(health.result.reasonCode, 'all-good');
    assert.equal(health.result.components.providerSync.state, 'skipped');
    assert.equal(health.result.components.providerSync.providerId, '');
    assert.equal(health.result.components.providerSync.reason, 'no-provider-configured');
  } finally {
    worker.stop();
  }
});

test('worker exports redacted config and previews imports with warnings and structured errors', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({ mode: 'local', profile: 'cindy', hermesPath: '', cindyProviderId: '', syncScope: 'url' }, { settingsFile: settings });
  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings });
  try {
    const exported = await worker.call('exportConfig', {
      config: {
        mode: 'local', profile: 'work', hermesPath: '', cindyProviderId: '', syncScope: 'url+models',
        baseUrl: 'https://api.example/v1', allowInsecureHttp: true,
        apiToken: 'must-not-be-exported', token: 'also-not-exported',
      },
    });
    assert.equal(exported.result.ok, true);
    assert.match(exported.result.filename, /^hermes-harness-config-\d{8}-\d{6}\.json$/);
    const text = exported.result.text;
    assert.ok(!text.includes('must-not-be-exported'));
    assert.ok(!text.includes('also-not-exported'));
    assert.ok(!text.includes('apiToken'));
    const parsed = JSON.parse(text);
    assert.equal(parsed.schemaVersion, 1);
    assert.equal(parsed.config.profile, 'work');
    assert.equal(parsed.config.syncScope, 'url+models');
    assert.equal(parsed.config.allowInsecureHttp, false);

    const preview = await worker.call('previewImportConfig', { text });
    assert.equal(preview.result.ok, true);
    assert.ok(preview.result.changed.some((c) => c.key === 'profile' && c.from === 'cindy' && c.to === 'work'));
    assert.equal(preview.result.config.allowInsecureHttp, false);
    assert.ok(Array.isArray(preview.result.warnings));

    const httpExport = await worker.call('exportConfig', {
      config: { mode: 'http', profile: 'work', baseUrl: 'http://bridge.example:8642', allowInsecureHttp: true },
    });
    assert.equal(httpExport.result.ok, true);
    assert.ok(!httpExport.result.text.includes('secret'));
    const httpPreview = await worker.call('previewImportConfig', { text: httpExport.result.text });
    assert.equal(httpPreview.result.ok, true);
    assert.equal(httpPreview.result.config.allowInsecureHttp, false);
    assert.equal(httpPreview.result.needsInsecureConfirmation, true);
    assert.ok(httpPreview.result.warnings.includes('insecure-http-confirmation-required'));

    const bad = await worker.call('previewImportConfig', { text: JSON.stringify({ schemaVersion: 1, config: { mode: 'local' }, unexpected: true }) });
    assert.equal(bad.result.ok, false);
    assert.equal(bad.result.error, 'invalid-config-file');
    assert.equal(bad.result.structuredError.code, 'invalid-config-file');
    assert.ok(bad.result.suggestions.some((s) => s.code === 'config-import-fix'));
    assert.equal(fs.readFileSync(settings, 'utf8').includes('bridge.example'), false, 'preview must not modify saved settings');
  } finally {
    worker.stop();
  }
});

test('worker records health history transitions, exposes safe actions and clears history', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(home, '.hermes', 'profiles', 'work'), { recursive: true });
  fs.writeFileSync(path.join(home, '.hermes', 'profiles', 'work', 'config.yaml'), 'model:\n  provider: acme\n');
  const flag = path.join(dir, 'fail.flag');
  const bin = path.join(dir, 'hermes-actions');
  const script = `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
if (fs.existsSync(${JSON.stringify(flag)})) { console.error('simulated cli failure'); process.exit(1); }
if (args.includes('--version')) { console.log('Hermes Agent v1.2.3'); process.exit(0); }
if (args.includes('--check')) { console.log('Hermes ACP check OK'); process.exit(0); }
if (args.includes('status')) { console.log('Gateway: running'); process.exit(0); }
process.exit(0);
`;
  const binPath = writeExecutable(bin, script);
  const settings = path.join(dir, 'settings.json');
  const healthFile = path.join(dir, 'health-history.json');
  const cfg = config.validateConfig({ mode: 'local', profile: 'work', hermesPath: binPath });
  assert.equal(cfg.ok, true);
  config.writeConfig(cfg.config, { settingsFile: settings });
  const modelCache = require('../node/model-cache.cjs');
  modelCache.recordSuccess(cfg.config, [{ id: 'custom:acme:m1', name: 'm1' }], { modelCacheFile: path.join(dir, 'model-cache.json'), now: Date.now() });
  const worker = spawnWorker({
    HOME: home, HERMES_HARNESS_SETTINGS: settings,
    HERMES_HARNESS_HEALTH_HISTORY: healthFile,
  });
  try {
    const healthy = await worker.call('connectionHealth', { config: cfg.config });
    assert.equal(healthy.result.state, 'healthy');
    assert.deepEqual(healthy.result.actions, []);
    assert.equal(healthy.result.history.count, 1);
    assert.equal(healthy.result.history.lastState, 'healthy');

    const repeated = await worker.call('connectionHealth', { config: cfg.config });
    assert.equal(repeated.result.history.count, 1, 'identical health state must not append duplicate history');
    let entries = (await worker.call('healthHistory', {})).result.entries;
    assert.equal(entries.length, 1);
    assert.equal(entries[0].state, 'healthy');

    fs.writeFileSync(flag, '1');
    const failed = await worker.call('connectionHealth', { config: cfg.config, refresh: true });
    assert.equal(failed.result.state, 'blocked');
    assert.ok(failed.result.actions.includes('run-diagnostics'));
    assert.equal(failed.result.actions.includes('detect-setup'), false);
    assert.equal(failed.result.history.count, 2);
    assert.equal(failed.result.history.lastState, 'blocked');
    const failedCached = await worker.call('connectionHealth', { config: cfg.config });
    assert.equal(failedCached.result.history.count, 2, 'cached failure state must not add duplicate history');

    const missing = await worker.call('connectionHealth', { config: Object.assign({}, cfg.config, { profile: 'ghost' }) });
    assert.equal(missing.result.state, 'blocked');
    assert.equal(missing.result.reasonCode, 'profile-missing');
    assert.deepEqual(missing.result.actions, ['detect-setup', 'run-diagnostics']);
    assert.equal(missing.result.history.count, 3);

    fs.unlinkSync(flag);
    modelCache.recordSuccess(cfg.config, [{ id: 'custom:acme:m1', name: 'm1' }], {
      modelCacheFile: path.join(dir, 'model-cache.json'), now: Date.now() - 31 * 60 * 1000,
    });
    const stale = await worker.call('connectionHealth', { config: cfg.config, refresh: true });
    assert.equal(stale.result.state, 'degraded');
    assert.equal(stale.result.reasonCode, 'model-cache-stale');
    assert.ok(stale.result.actions.includes('refresh-models'));
    assert.ok(stale.result.actions.includes('run-diagnostics'));
    assert.equal(stale.result.history.count, 4);

    const diag = await worker.call('runDiagnostics', {});
    assert.ok(diag.result.healthHistory);
    assert.ok(diag.result.healthHistory.count >= 4);
    assert.ok(Array.isArray(diag.result.healthHistory.recent));
    assert.match(diag.result.report, /healthHistory: entries=\d+/);
    assert.match(diag.result.report, /state=blocked/);

    const cleared = await worker.call('clearHealthHistory', {});
    assert.equal(cleared.result.ok, true);
    assert.deepEqual(cleared.result.entries, []);
    entries = (await worker.call('healthHistory', {})).result.entries;
    assert.deepEqual(entries, []);
    assert.equal(fs.existsSync(healthFile), true);
  } finally {
    worker.stop();
  }
});

test('worker previews backup restore diff read-only and rejects invalid backups', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const profileDir = path.join(home, '.hermes', 'profiles', 'work');
  fs.mkdirSync(profileDir, { recursive: true });
  const profileFile = path.join(profileDir, 'config.yaml');
  const current = 'model:\n  provider: acme\n  base_url: https://old.example/v1\n  api_key: old-secret-value\n';
  fs.writeFileSync(profileFile, current);
  const dataDir = path.join(dir, 'plugin-data');
  fs.mkdirSync(dataDir, { recursive: true });
  const yamlBackup = require('../node/yaml-backup.cjs');
  const backupText = 'model:\n  provider: acme\n  base_url: https://new.example/v1\n  api_key: new-secret-value\n  added: 1\n';
  const backup = yamlBackup.createBackup('work', backupText, { dataDir });
  assert.equal(backup.ok, true);
  const settings = path.join(dir, 'settings.json');
  const cfg = config.validateConfig({ mode: 'local', profile: 'work', hermesPath: '' });
  config.writeConfig(cfg.config, { settingsFile: settings });
  const worker = spawnWorker({
    HOME: home, HERMES_HARNESS_SETTINGS: settings, HERMES_HARNESS_DATA_DIR: dataDir,
  });
  try {
    const preview = await worker.call('previewRestoreBackup', { name: backup.name, profile: 'work' });
    assert.equal(preview.result.ok, true);
    assert.equal(preview.result.changed, true);
    assert.equal(preview.result.added, 3);
    assert.equal(preview.result.removed, 2);
    assert.ok(Array.isArray(preview.result.preview));
    assert.ok(preview.result.preview.some((line) => line.startsWith('+')));
    assert.ok(preview.result.preview.some((line) => line.startsWith('-')));
    const text = preview.result.preview.join('\n');
    assert.ok(!text.includes('old-secret-value'));
    assert.ok(!text.includes('new-secret-value'));
    assert.equal(fs.readFileSync(profileFile, 'utf8'), current, 'preview must not modify profile config');

    const invalid = await worker.call('previewRestoreBackup', { name: '../bad.yaml', profile: 'work' });
    assert.equal(invalid.result.ok, false);
    assert.equal(invalid.result.error, 'invalid-backup');
    const missing = await worker.call('previewRestoreBackup', { name: '20990101-000000-000-abcdef.yaml', profile: 'work' });
    assert.equal(missing.result.ok, false);
    assert.equal(missing.result.error, 'backup-not-found');
  } finally {
    worker.stop();
  }
});
