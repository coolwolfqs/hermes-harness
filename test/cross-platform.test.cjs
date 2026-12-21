'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const config = require('../node/config.cjs');
const proc = require('../node/process.cjs');
const atomic = require('../node/fs-atomic.cjs');
const remoteWorkspace = require('../node/remote-workspace.cjs');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-cross-platform-'));
}

test('Windows command shims route through cmd.exe only on win32', () => {
  const spec = proc.commandSpec('C:\\Users\\me\\AppData\\Roaming\\npm\\hermes.cmd', ['-p', 'cindy', 'acp'], {
    platform: 'win32', env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
  });
  assert.equal(spec.command, 'C:\\Windows\\System32\\cmd.exe');
  assert.deepEqual(spec.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.match(spec.args[3], /^""C:\\Users\\me\\AppData\\Roaming\\npm\\hermes\.cmd" "-p" "cindy" "acp""$/);
  assert.equal(spec.options.windowsVerbatimArguments, true);
  assert.equal(spec.options.platform, undefined);

  const exe = proc.commandSpec('C:\\Program Files\\Hermes\\hermes.exe', ['acp'], { platform: 'win32' });
  assert.equal(exe.command, 'C:\\Program Files\\Hermes\\hermes.exe');
  assert.deepEqual(exe.args, ['acp']);

  const macCmd = proc.commandSpec('/opt/homebrew/bin/hermes.cmd', ['acp'], { platform: 'darwin' });
  assert.equal(macCmd.command, '/opt/homebrew/bin/hermes.cmd');
  assert.deepEqual(macCmd.args, ['acp']);
});

test('Windows executable detection accepts regular files and finds .cmd shims', () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const appData = path.join(home, 'AppData', 'Roaming');
  const localAppData = path.join(home, 'AppData', 'Local');
  const npmDir = path.join(appData, 'npm');
  fs.mkdirSync(npmDir, { recursive: true });
  const shim = path.join(npmDir, 'hermes.cmd');
  fs.writeFileSync(shim, '@echo off\r\n');
  fs.chmodSync(shim, 0o644);
  const options = {
    home, platform: 'win32', env: { APPDATA: appData, LOCALAPPDATA: localAppData, PATH: '' },
  };
  assert.equal(config.isExecutable(shim, { platform: 'win32' }), true);
  if (process.platform !== 'win32') {
    assert.equal(config.isExecutable(shim, { platform: 'linux' }), false);
  }
  const found = config.findHermes({ hermesPath: '' }, options);
  assert.equal(found.path, shim);
  assert.equal(found.source, 'auto');
  const candidates = require('../node/paths.cjs').hermesExecutableCandidates(options);
  assert.ok(candidates.includes(path.join(npmDir, 'hermes.cmd')));
});

test('atomic writes replace existing files and retry transient Windows rename errors', () => {
  const dir = tempDir();
  const file = path.join(dir, 'state.json');
  fs.writeFileSync(file, 'old', { mode: 0o644 });
  atomic.writeFileAtomicSync(file, 'new\n', { mode: 0o600 });
  assert.equal(fs.readFileSync(file, 'utf8'), 'new\n');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }

  const originalRename = fs.renameSync;
  let failures = 2;
  fs.renameSync = function (from, to) {
    if (failures > 0) {
      failures -= 1;
      const err = new Error('transient lock');
      err.code = 'EPERM';
      throw err;
    }
    return originalRename.call(fs, from, to);
  };
  try {
    atomic.writeFileAtomicSync(file, 'retried\n', { mode: 0o600 });
  } finally {
    fs.renameSync = originalRename;
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'retried\n');
  const leftovers = fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});

test('remote workspace mirrors profile credentials with copy fallback when symlinks fail', () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const env = { HOME: home, HERMES_HOME: path.join(home, '.hermes') };
  const sourceDir = path.join(home, '.hermes', 'profiles', 'work');
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.writeFileSync(path.join(sourceDir, 'config.yaml'), 'model:\n  provider: newapi\nplatform_toolsets:\n  acp: [files]\n');
  fs.writeFileSync(path.join(sourceDir, '.env'), 'HERMES_API_KEY=fixture\n');

  const originalSymlink = fs.symlinkSync;
  fs.symlinkSync = function () {
    const err = new Error('symlink privilege required');
    err.code = 'EPERM';
    throw err;
  };
  let workspace = null;
  try {
    workspace = remoteWorkspace.prepareRemoteWorkspace({ profile: 'work', homeDir: home, env });
  } finally {
    fs.symlinkSync = originalSymlink;
  }
  assert.ok(workspace);
  const copied = path.join(workspace.home, '.env');
  assert.equal(fs.lstatSync(copied).isSymbolicLink(), false);
  assert.equal(fs.readFileSync(copied, 'utf8'), 'HERMES_API_KEY=fixture\n');
  const scratch = workspace.home;
  workspace.cleanup();
  assert.equal(fs.existsSync(scratch), false);
});
