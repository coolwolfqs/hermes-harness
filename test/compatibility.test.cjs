'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const paths = require('../node/paths.cjs');
const config = require('../node/config.cjs');
const ssh = require('../node/ssh.cjs');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-compat-'));
}

test('cross-platform path resolution smoke: macOS, Linux XDG and Windows', () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });

  const mac = paths.settingsFilePath({ home, platform: 'darwin', env: {} });
  assert.equal(mac, path.join(home, 'Library', 'Application Support', 'cindy-hermes', 'settings.json'));
  const linux = paths.settingsFilePath({ home, platform: 'linux', env: { XDG_DATA_HOME: path.join(dir, 'xdg') } });
  assert.equal(linux, path.join(dir, 'xdg', 'cindy-hermes', 'settings.json'));
  const win = paths.settingsFilePath({ home, platform: 'win32', env: { APPDATA: path.join(dir, 'appdata') } });
  assert.equal(win, path.join(dir, 'appdata', 'cindy-hermes', 'settings.json'));
  const custom = paths.settingsFilePath({ home, platform: 'linux', env: { HERMES_HARNESS_DATA_DIR: path.join(dir, 'custom-data') } });
  assert.equal(custom, path.join(dir, 'custom-data', 'settings.json'));

  const hermesHome = path.join(dir, 'custom-hermes');
  fs.mkdirSync(path.join(hermesHome, 'profiles', 'alpha'), { recursive: true });
  fs.writeFileSync(path.join(hermesHome, 'config.yaml'), 'model: {}\n');
  fs.writeFileSync(path.join(hermesHome, 'profiles', 'alpha', 'config.yaml'), 'model: {}\n');
  assert.deepEqual(paths.listHermesProfiles({ home, env: { HERMES_HOME: hermesHome } }), [
    { id: 'default', exists: true },
    { id: 'alpha', exists: true },
  ]);

  const macBins = paths.hermesExecutableCandidates({ home, platform: 'darwin', env: { PATH: '/usr/bin' } });
  const winBins = paths.hermesExecutableCandidates({ home, platform: 'win32', env: { APPDATA: path.join(dir, 'appdata'), LOCALAPPDATA: path.join(dir, 'local'), PATH: '' } });
  assert.ok(macBins.includes('/opt/homebrew/bin/hermes'));
  assert.ok(winBins.includes(path.join(dir, 'local', 'Programs', 'hermes', 'hermes.exe')));
  assert.ok(winBins.includes(path.join(dir, 'appdata', 'npm', 'hermes.cmd')));

  const linuxCindy = paths.cindyDataDirs({ home, platform: 'linux', env: { XDG_CONFIG_HOME: '/cfg' } });
  assert.deepEqual(linuxCindy, ['/cfg/Cindy']);
  const winCindy = paths.cindyDataDirs({ home, platform: 'win32', env: { APPDATA: path.join(dir, 'appdata'), LOCALAPPDATA: path.join(dir, 'local') } });
  assert.deepEqual(winCindy, [path.join(dir, 'appdata', 'Cindy'), path.join(dir, 'local', 'Cindy')]);
});

test('cross-platform config and SSH validation stays portable', () => {
  const dir = tempDir();
  const defaults = config.readConfig({ settingsFile: path.join(dir, 'absent.json'), env: {} });
  assert.equal(defaults.mode, 'local');
  assert.equal(defaults.sshHost, '');
  assert.equal(defaults.sshPort, '');
  assert.equal(defaults.sshProfile, '');
  assert.equal(defaults.syncScope, 'url');
  assert.equal(config.validateConfig({ mode: 'http', baseUrl: 'https://example.test/path' }).ok, true);
  assert.equal(config.validateConfig({ mode: 'http', baseUrl: 'http://example.test' }).error, 'insecure-http-unconfirmed');
  assert.equal(config.validateConfig({ mode: 'ssh', sshHost: 'u@h', sshPort: '2200', sshProfile: 'work' }).ok, true);
  assert.equal(config.validateConfig({ mode: 'ssh', sshHost: 'u@h', sshExtraArgs: '-o ProxyCommand=id' }).error, 'invalid-sshExtraArgs');

  assert.equal(ssh.remoteHermesCommand({ sshHermesPath: '~/bin/hermes' }, ['acp']), '"$HOME"/\'bin/hermes\' acp');
  assert.equal(ssh.remoteHermesCommand({ sshHermesPath: 'hermes', sshProfile: 'work' }, ssh.remoteProfileArgs({ sshProfile: 'work' }).concat(['acp'])), 'hermes -p work acp');
  assert.match(ssh.remoteStatusCommand({ sshProfile: 'work' }), /hermes -p work acp --check/);
  const args = ssh.buildSshArgs({ sshHost: 'u@h', sshPort: '2222', sshIdentityFile: '~/key' }, 'true', { home: dir, env: {} });
  assert.equal(args[args.indexOf('-p') + 1], '2222');
  assert.equal(args[args.indexOf('-i') + 1], path.join(dir, 'key'));
});

test('supported UI locales, docs mappings and settings elements are consistent', () => {
  const settingsSource = fs.readFileSync(path.join(ROOT, 'settings.js'), 'utf8');
  const start = settingsSource.indexOf('var STR = {');
  const end = settingsSource.indexOf('\n  };\n  var t = STR', start);
  const table = new Function('return ' + settingsSource.slice(start + 'var STR = '.length, end + 4))();
  for (const lang of ['zh-CN', 'en', 'ja', 'ko']) {
    assert.ok(table[lang], 'missing UI locale ' + lang);
    assert.deepEqual(Object.keys(table[lang]).sort(), Object.keys(table.en).sort());
    assert.deepEqual(Object.keys(table[lang].errors).sort(), Object.keys(table.en.errors).sort());
  }

  const ghost = JSON.parse(fs.readFileSync(path.join(ROOT, 'ghost.json'), 'utf8'));
  assert.equal(ghost.version, '1.9.0');
  assert.equal(ghost.readme.en, 'README.md');
  assert.equal(ghost.readme['zh-CN'], 'README.zh-CN.md');
  assert.ok(ghost.readme.ja, 'ghost.json readme.ja missing');
  assert.ok(ghost.readme.ko, 'ghost.json readme.ko missing');
  for (const file of Object.values(ghost.readme)) {
    const full = path.join(ROOT, file);
    assert.ok(fs.existsSync(full), 'missing README file ' + file);
    assert.ok(fs.statSync(full).size > 1000, 'README too small ' + file);
  }

  const html = fs.readFileSync(path.join(ROOT, 'settings.html'), 'utf8');
  for (const id of ['profile', 'ssh-profile', 'cindy-provider', 'provider-hint', 'sync-scope', 'sync-preview-btn', 'probe-btn', 'diagnostics-btn', 'copy-report-btn', 'save-report-btn', 'model-cache-status', 'probe-result', 'diagnostics-result']) {
    assert.ok(html.includes('id="' + id + '"'), 'missing settings element ' + id);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, ghost.version);
  assert.ok(pkg.scripts && pkg.scripts.verify && pkg.scripts.test && pkg.scripts.check);

  const harness = ghost.harnesses && ghost.harnesses[0];
  assert.ok(harness && harness.locales, 'ghost harness locales missing');
  for (const lang of ['zh-CN', 'en', 'ja', 'ko']) {
    assert.ok(harness.locales[lang], 'missing harness locale ' + lang);
    assert.ok(harness.locales[lang].name && harness.locales[lang].name.trim(), 'empty harness name for ' + lang);
    assert.ok(harness.locales[lang].description && harness.locales[lang].description.trim(), 'empty harness description for ' + lang);
  }
  assert.match(harness.locales['ja'].description, /Hermes/);
  assert.match(harness.locales['ko'].description, /Hermes/);
});

test('version matrix smoke: single source version check passes', () => {
  const verify = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify.cjs'), '--check-only'], {
    cwd: ROOT, encoding: 'utf8',
  });
  assert.equal(verify.status, 0, verify.stderr || verify.stdout);
  assert.match(verify.stdout, /syntax OK/);
});
