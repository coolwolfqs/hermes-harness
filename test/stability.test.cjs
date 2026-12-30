'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const config = require('../node/config.cjs');
const syncHistory = require('../node/sync-history.cjs');
const diagnosticsHistory = require('../node/diagnostics-history.cjs');
const modelCache = require('../node/model-cache.cjs');
const yamlBackup = require('../node/yaml-backup.cjs');

const ROOT = path.resolve(__dirname, '..');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-stability-'));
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
    call(method, params) {
      return new Promise((resolve, reject) => {
        const reqId = ++id;
        const timer = setTimeout(() => { waiting.delete(reqId); reject(new Error('worker timeout: ' + method)); }, 12000);
        waiting.set(reqId, (msg) => { clearTimeout(timer); resolve(msg); });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: reqId, method, params: params || {} }) + '\n');
      });
    },
    stop() { child.stdin.end(); child.kill(); },
  };
}

test('corrupted local state files recover to safe defaults and rewrite valid state', () => {
  const dir = tempDir();
  const settingsFile = path.join(dir, 'settings.json');
  fs.writeFileSync(settingsFile, '{broken json');
  const cfg = config.readConfig({ home: dir, settingsFile, env: {} });
  assert.deepEqual(cfg, config.DEFAULTS);

  const historyFile = path.join(dir, 'sync-history.json');
  fs.writeFileSync(historyFile, '{broken');
  assert.deepEqual(syncHistory.listHistory({ historyFile }), []);
  syncHistory.recordSync({ at: 1000, ok: true, providerId: 'newapi', profile: 'work', scope: 'url' }, { historyFile });
  assert.equal(syncHistory.listHistory({ historyFile }).length, 1);
  assert.equal(JSON.parse(fs.readFileSync(historyFile, 'utf8')).entries.length, 1);

  // Invalid entries in a structurally valid history file are ignored.
  fs.writeFileSync(historyFile, JSON.stringify({ version: 1, entries: [{ bad: true }, { at: 2000, ok: false, error: 'token=leak-me' }] }));
  const filtered = syncHistory.listHistory({ historyFile });
  assert.equal(filtered.length, 1);
  assert.ok(!filtered[0].error.includes('leak-me'));

  const diagFile = path.join(dir, 'diagnostics-history.json');
  fs.writeFileSync(diagFile, 'not json');
  assert.deepEqual(diagnosticsHistory.list({ historyFile: diagFile }), []);
  diagnosticsHistory.record({ at: 1000, ok: true, mode: 'local', report: 'ok token=secret-value' }, { historyFile: diagFile });
  const diagEntries = diagnosticsHistory.list({ historyFile: diagFile });
  assert.equal(diagEntries.length, 1);
  assert.ok(!diagEntries[0].report.includes('secret-value'));

  const cacheFile = path.join(dir, 'model-cache.json');
  fs.writeFileSync(cacheFile, JSON.stringify({ version: 1, records: {
    '0123456789abcdef0123456789abcdef': { source: 'local', kind: 'acp', models: 'not-an-array' },
  } }));
  assert.deepEqual(modelCache.readCache({ modelCacheFile: cacheFile }), { version: modelCache.CACHE_VERSION, records: {} });
  const localCfg = { mode: 'local', profile: 'work', hermesPath: '' };
  modelCache.recordSuccess(localCfg, [{ id: 'm1', name: 'm1' }], { modelCacheFile: cacheFile, now: 5000 });
  assert.equal(modelCache.getEntry(localCfg, { modelCacheFile: cacheFile }).models.length, 1);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(cacheFile).mode & 0o777, 0o600);
  }
});

test('backup recovery rejects oversized or invalid backup inputs and keeps rolling state valid', () => {
  const dir = tempDir();
  const options = { dataDir: dir };
  const tooLarge = 'x'.repeat(yamlBackup.MAX_BYTES + 1);
  const rejected = yamlBackup.createBackup('work', tooLarge, options);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error, 'config-too-large');
  const made = yamlBackup.createBackup('work', 'model:\n  provider: newapi\n', options);
  assert.equal(made.ok, true);
  const backupDir = yamlBackup.backupsRoot('work', options);
  // Oversized file with a valid name is ignored by listing and rejected on read.
  const oversizedName = '20260101-000000-000-abcdef.yaml';
  fs.writeFileSync(path.join(backupDir, oversizedName), tooLarge, { mode: 0o600 });
  const listed = yamlBackup.listBackups('work', options);
  assert.equal(listed.ok, true);
  assert.ok(!listed.backups.some((b) => b.name === oversizedName));
  const read = yamlBackup.readBackup('work', oversizedName, options);
  assert.equal(read.ok, false);
  assert.equal(read.error, 'config-too-large');
  // Corrupted cache/history should not block a fresh successful backup.
  fs.writeFileSync(path.join(dir, 'model-cache.json'), '{broken');
  assert.equal(yamlBackup.createBackup('work', 'model:\n  provider: newapi\n', options).ok, true);
});

test('concurrent worker model discovery is single-flight and config writes are serialized', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const dataDir = path.join(dir, 'data');
  const bin = path.join(dir, 'hermes-models');
  const log = path.join(dir, 'models.log');
  const script = `#!${process.execPath}
const fs = require('fs');
const readline = require('readline');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, 'ARGV ' + JSON.stringify(args) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { agentCapabilities: {} } }));
  } else if (msg.method === 'session/new') {
    setTimeout(() => {
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {
        sessionId: 'concurrent-s1',
        models: { availableModels: [{ modelId: 'custom:newapi:m1', name: 'm1' }] },
      } }));
    }, 120);
  }
});
`;
  const binPath = writeExecutable(bin, script);
  const settings = path.join(dir, 'settings.json');
  config.writeConfig({ mode: 'local', profile: 'cindy', hermesPath: binPath, sshHost: '', sshCwd: '' }, { settingsFile: settings });
  const worker = spawnWorker({ HOME: home, HERMES_HARNESS_SETTINGS: settings, HERMES_HARNESS_DATA_DIR: dataDir });
  try {
    const results = await Promise.all(Array.from({ length: 5 }, () => worker.call('models')));
    for (const item of results) assert.deepEqual(item.result, [{ id: 'custom:newapi:m1', name: 'm1' }]);
    const launches = fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('ARGV ')).length;
    assert.equal(launches, 1, 'concurrent models calls must share one ACP discovery');
  } finally {
    worker.stop();
  }
});

test('concurrent profile syncs serialize with one backup and recover from corrupt history', async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const dataDir = path.join(dir, 'data');
  const profileDir = path.join(home, '.hermes', 'profiles', 'work');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'sync-history.json'), '{corrupt');
  fs.writeFileSync(path.join(dataDir, 'model-cache.json'), 'not-json');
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
  config.writeConfig({ mode: 'local', profile: 'work', hermesPath: '', cindyProviderId: 'newapi', syncScope: 'url' }, { settingsFile: settings });
  const worker = spawnWorker({
    HOME: home, HERMES_HARNESS_SETTINGS: settings,
    CINDY_DATA_DIR: cindy, HERMES_HARNESS_DATA_DIR: dataDir,
  });
  try {
    const results = await Promise.all([0, 1, 2].map(() => worker.call('syncFromCindy')));
    for (const item of results) assert.equal(item.result.ok, true);
    assert.equal(results.filter((item) => item.result.changed === true).length, 1);
    const finalText = fs.readFileSync(profileFile, 'utf8');
    assert.match(finalText, /http:\/\/10\.1\.1\.22:3000\/v1/);
    const backups = await worker.call('listBackups', {});
    assert.equal(backups.result.backups.length, 1);
    const history = await worker.call('syncHistory', {});
    assert.equal(history.result.ok, true);
    const total = history.result.entries.reduce((sum, entry) => sum + (entry.repeatCount || 1), 0);
    assert.equal(total, 3);
    assert.equal(history.result.entries.filter((entry) => entry.changed === true).length, 1);
    assert.ok(history.result.entries.some((entry) => entry.changed === false && (entry.repeatCount || 1) >= 2));
    for (const entry of history.result.entries) assert.equal(entry.ok, true);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(path.join(dataDir, 'sync-history.json')).mode & 0o777, 0o600);
    }
  } finally {
    worker.stop();
  }
});
