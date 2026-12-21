'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const remoteWorkspace = require('../node/ssh-remote-workspace.cjs');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ssh-remote-workspace-test-'));
}

function writeExecutable(file, content) {
  fs.writeFileSync(file, content, { mode: 0o755 });
  fs.chmodSync(file, 0o755);
}

function shellEnv(home) {
  const env = Object.assign({}, process.env, { HOME: home });
  delete env.HERMES_HOME;
  delete env.HERMES_PROFILE;
  delete env.HERMES_BIN;
  return env;
}

test('remote prepare script creates an isolated profile and cleanup removes it', { skip: process.platform === 'win32' }, () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const source = path.join(home, '.hermes', 'profiles', 'work');
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, 'config.yaml'), [
    'model:',
    '  default: demo-model',
    '  provider: newapi',
    '  base_url: http://10.0.0.1:3000/v1',
    'platform_toolsets:',
    '  acp:',
    '    - hermes-acp',
    'plugins:',
    '  enabled:',
    '    - google',
    '_default_plugins_installed: []',
    'mcp_servers:',
    '  unsafe:',
    '    command: echo',
    'hooks:',
    '  pre: something',
    'gateway:',
    '  multiplex_profiles: true',
    '  standalone: false',
    'providers:',
    '  newapi:',
    '    base_url: http://10.0.0.1:3000/v1',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(source, '.env'), 'SHOULD_NOT_BE_READ=1\n');
  fs.writeFileSync(path.join(source, 'provider_models_cache.json'), '{"ok":true}\n');
  fs.writeFileSync(path.join(source, 'models_dev_cache.etag'), 'etag\n');

  const script = remoteWorkspace.buildRemotePrepareScript({ sshProfile: 'work' }, 'cindy-remote-0123456789ab');
  const result = spawnSync('sh', ['-c', script], { env: shellEnv(home), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stdout.includes('SHOULD_NOT_BE_READ'));
  const parsed = remoteWorkspace.parsePrepareOutput(result.stdout);
  assert.equal(parsed.ok, true, parsed.error);
  assert.equal(parsed.home, home);
  assert.equal(parsed.profile, 'work');
  assert.equal(parsed.scratch, path.join(home, '.hermes', 'profiles', 'cindy-remote-0123456789ab'));
  assert.equal(parsed.cwd, path.join(parsed.scratch, 'cwd'));

  const patched = fs.readFileSync(path.join(parsed.scratch, 'config.yaml'), 'utf8');
  assert.match(patched, /^platform_toolsets:\n  acp: \[\]$/m);
  assert.doesNotMatch(patched, /hermes-acp|google|unsafe|mcp_servers|hooks|_default_plugins_installed/);
  assert.match(patched, /model:\n  default: demo-model/);
  assert.match(patched, /providers:\n  newapi:/);
  assert.match(patched, /^gateway:\n  standalone: true\n  multiplex_profiles: true$/m);
  assert.doesNotMatch(patched, /standalone: false/);
  assert.equal((patched.match(/^gateway:/gm) || []).length, 1);
  assert.equal(fs.lstatSync(path.join(parsed.scratch, '.env')).isSymbolicLink(), true);
  assert.equal(fs.readlinkSync(path.join(parsed.scratch, '.env')), path.join(source, '.env'));
  assert.equal(fs.lstatSync(path.join(parsed.scratch, 'provider_models_cache.json')).isSymbolicLink(), true);
  assert.equal(fs.lstatSync(path.join(parsed.scratch, 'models_dev_cache.etag')).isSymbolicLink(), true);
  assert.equal(fs.statSync(path.join(parsed.scratch, 'config.yaml')).mode & 0o777, 0o600);
  assert.equal(fs.statSync(parsed.scratch).mode & 0o777, 0o700);
  assert.equal(fs.statSync(parsed.cwd).mode & 0o777, 0o700);

  const cleanup = remoteWorkspace.buildCleanupScript(parsed.scratch);
  assert.ok(cleanup.startsWith('rm -rf -- '));
  const cleaned = spawnSync('sh', ['-c', cleanup], { env: shellEnv(home), encoding: 'utf8' });
  assert.equal(cleaned.status, 0, cleaned.stderr);
  assert.equal(fs.existsSync(parsed.scratch), false);
});

test('remote prepare script supports the default profile and cleans up on failure', { skip: process.platform === 'win32' }, () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(home, '.hermes'), { recursive: true });
  fs.writeFileSync(path.join(home, '.hermes', 'config.yaml'), 'model:\n  default: root-model\n');
  const script = remoteWorkspace.buildRemotePrepareScript({}, 'cindy-remote-abcdef123456');
  const result = spawnSync('sh', ['-c', script], { env: shellEnv(home), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const parsed = remoteWorkspace.parsePrepareOutput(result.stdout);
  assert.equal(parsed.ok, true, parsed.error);
  assert.equal(parsed.profile, 'default');
  assert.equal(parsed.scratch, path.join(home, '.hermes', 'profiles', 'cindy-remote-abcdef123456'));
  assert.match(fs.readFileSync(path.join(parsed.scratch, 'config.yaml'), 'utf8'), /model:\n  default: root-model/);
  assert.match(fs.readFileSync(path.join(parsed.scratch, 'config.yaml'), 'utf8'), /platform_toolsets:\n  acp: \[\]/);
  assert.match(fs.readFileSync(path.join(parsed.scratch, 'config.yaml'), 'utf8'), /gateway:\n  standalone: true/);

  const missingHome = path.join(dir, 'missing-home');
  const missing = spawnSync('sh', ['-c', script], { env: shellEnv(missingHome), encoding: 'utf8' });
  assert.equal(missing.status, 78);
  assert.match(missing.stderr, /ERROR=config-not-found/);
  assert.equal(fs.existsSync(path.join(missingHome, '.hermes', 'profiles', 'cindy-remote-abcdef123456')), false);
});

test('remote prepare script rejects invalid profile and invalid scratch names', () => {
  assert.throws(() => remoteWorkspace.buildRemotePrepareScript({ sshProfile: '../escape' }, 'cindy-remote-abcdef123456'));
  assert.throws(() => remoteWorkspace.buildRemotePrepareScript({ sshProfile: 'work' }, 'not-a-scratch'));
  assert.equal(remoteWorkspace.validateScratchPath('/root/.hermes/profiles/cindy-remote-abcdef123456'), '/root/.hermes/profiles/cindy-remote-abcdef123456');
  assert.equal(remoteWorkspace.validateScratchPath('/root/.hermes/profiles/cindy-remote-nothex'), '');
  assert.equal(remoteWorkspace.validateScratchPath('/root/.hermes/profiles/../cindy-remote-abcdef123456'), '');
  assert.equal(remoteWorkspace.validateScratchPath('/tmp/cindy-remote-abcdef123456'), '');
  assert.equal(remoteWorkspace.buildCleanupScript('/etc/passwd'), '');
  assert.equal(remoteWorkspace.parsePrepareOutput('HOME=relative\nPROFILE=work\nSCRATCH=/tmp/x\n').ok, false);
  assert.equal(remoteWorkspace.parsePrepareOutput('HOME=/root\nPROFILE=work\nSCRATCH=/root/.hermes/profiles/cindy-remote-abcdef123456\nCWD=/root/.hermes/profiles/other/cwd\n').ok, false);
});

test('SSH remote workspace preparation and cleanup use ssh args and validate outputs', { skip: process.platform === 'win32' }, async () => {
  const dir = tempDir();
  const home = path.join(dir, 'home');
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const log = path.join(dir, 'ssh.log');
  const fakeSsh = path.join(binDir, 'ssh');
  const script = `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
const last = String(args[args.length - 1] || '');
if (last.startsWith('rm -rf -- ')) process.exit(0);
console.log('HOME=/home/tester');
console.log('PROFILE=work');
console.log('SCRATCH=/home/tester/.hermes/profiles/cindy-remote-abcdef123456');
console.log('CWD=/home/tester/.hermes/profiles/cindy-remote-abcdef123456/cwd');
process.exit(0);
`;
  writeExecutable(fakeSsh, script);
  const env = Object.assign({}, process.env, {
    HOME: home,
    PATH: binDir + path.delimiter + process.env.PATH,
  });
  const cfg = {
    sshHost: 'root@10.1.1.55', sshPort: '2222', sshIdentityFile: '~/id_ed25519',
    sshProxyJump: 'jump@bastion:22', sshProfile: 'work',
  };
  const workspace = await remoteWorkspace.prepareSshRemoteWorkspace(cfg, { home, env });
  assert.equal(workspace.ok, true);
  assert.equal(workspace.home, '/home/tester');
  assert.equal(workspace.profile, 'work');
  assert.equal(workspace.scratch, '/home/tester/.hermes/profiles/cindy-remote-abcdef123456');
  assert.equal(workspace.cwd, workspace.scratch + '/cwd');

  let lines = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(lines.length, 1);
  const prepareArgv = lines[0];
  assert.equal(prepareArgv[prepareArgv.indexOf('-p') + 1], '2222');
  assert.equal(prepareArgv[prepareArgv.indexOf('-i') + 1], path.join(home, 'id_ed25519'));
  assert.equal(prepareArgv[prepareArgv.indexOf('-J') + 1], 'jump@bastion:22');
  assert.match(prepareArgv[prepareArgv.length - 1], /cindy-remote-/);
  assert.match(prepareArgv[prepareArgv.length - 1], /platform_toolsets/);

  const cleaned = await workspace.cleanup();
  assert.equal(cleaned.ok, true);
  lines = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(lines.length, 2);
  assert.equal(lines[1][lines[1].length - 1], "rm -rf -- '/home/tester/.hermes/profiles/cindy-remote-abcdef123456'");

  const syncClean = workspace.cleanupSync();
  assert.equal(syncClean.ok, true);
  lines = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(lines.length, 3);

  const invalid = await remoteWorkspace.cleanupRemoteWorkspace(cfg, '/etc/passwd', { home, env });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error, 'invalid-scratch-path');
  assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 3);
});
