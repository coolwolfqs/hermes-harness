'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const paths = require('../node/paths.cjs');
const rw = require('../node/remote-workspace.cjs');
const sshRw = require('../node/ssh-remote-workspace.cjs');

test('listHermesProfiles filters out temporary cindy-remote scratch profiles', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-prof-filter-'));
  try {
    const hermesHome = path.join(home, '.hermes');
    const profiles = path.join(hermesHome, 'profiles');
    fs.mkdirSync(path.join(profiles, 'work'), { recursive: true });
    fs.mkdirSync(path.join(profiles, 'cindy-remote-0123456789ab'), { recursive: true });
    fs.writeFileSync(path.join(hermesHome, 'config.yaml'), 'model: x\n');
    fs.writeFileSync(path.join(profiles, 'work', 'config.yaml'), 'model: y\n');
    fs.writeFileSync(path.join(profiles, 'cindy-remote-0123456789ab', 'config.yaml'), 'model: z\n');

    assert.equal(paths.isScratchProfileName('cindy-remote-0123456789ab'), true);
    assert.equal(paths.isScratchProfileName('work'), false);
    const list = paths.listHermesProfiles({ home, env: { HOME: home } });
    assert.deepEqual(list.map((p) => p.id), ['default', 'work']);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('remote workspace strips platforms block and cleans only stale scratch dirs', () => {
  const patched = rw.patchConfigForRemoteWorkspace([
    'model: deepseek-v4.1-flash',
    'platforms:',
    '  api_server:',
    '    port: 8642',
    '  telegram:',
    '    token: fake',
    'plugins:',
    '  - foo',
    'gateway:',
    '  mode: multiplex',
    '',
  ].join('\n'));
  assert.ok(!patched.includes('platforms:'));
  assert.ok(!patched.includes('8642'));
  assert.ok(!patched.includes('plugins:'));
  assert.ok(patched.includes('standalone: true'));
  assert.ok(patched.includes('acp: []'));

  const sshScript = sshRw.buildRemotePrepareScript({ sshProfile: 'default' }, 'cindy-remote-abcdef012345');
  assert.ok(sshScript.includes('key == "platforms"'));
  assert.ok(sshScript.includes('-name "cindy-remote-*" -mmin +60'));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-scratch-gc-'));
  try {
    const stale = path.join(dir, 'cindy-remote-111111111111');
    const fresh = path.join(dir, 'cindy-remote-222222222222');
    const real = path.join(dir, 'my-agent');
    for (const d of [stale, fresh, real]) fs.mkdirSync(d, { recursive: true });
    const oldTime = new Date(Date.now() - 2 * 60 * 60 * 1000);
    fs.utimesSync(stale, oldTime, oldTime);
    fs.utimesSync(real, oldTime, oldTime);

    const removed = rw.cleanupStaleScratchProfiles(dir, { maxAgeMs: 60 * 60 * 1000 });
    assert.equal(removed, 1);
    assert.equal(fs.existsSync(stale), false);
    assert.equal(fs.existsSync(fresh), true);
    assert.equal(fs.existsSync(real), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
