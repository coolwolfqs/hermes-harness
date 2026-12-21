#!/usr/bin/env node
'use strict';

/**
 * Run `npm run verify` on a remote POSIX host (e.g. Linux) over SSH.
 * Uses COPYFILE_DISABLE=1 and excludes .git/, node_modules/, *.cindy and ._*
 * AppleDouble files, then removes the remote temp directory unconditionally.
 */

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const HOST_RE = /^(?:[A-Za-z0-9._-]+@)?(?:\[[0-9A-Fa-f:]+\]|[A-Za-z0-9][A-Za-z0-9._-]*)$/;

function validateTarget(target) {
  const value = typeof target === 'string' ? target.trim() : '';
  if (!value || value.startsWith('-') || !HOST_RE.test(value)) {
    throw new Error('Invalid SSH target: ' + value);
  }
  return value;
}

function buildRemoteCommand(remoteDir) {
  return [
    `tar -xzf - -C '${remoteDir}' 2>/dev/null`,
    `find '${remoteDir}' -name '._*' -delete`,
    `node -v`,
    `npm -v`,
    `(hermes --version 2>/dev/null | head -n 1 || true)`,
    `cd '${remoteDir}' && npm run verify`,
  ].join(' && ') + `; RC=$?; rm -rf '${remoteDir}'; exit $RC`;
}

function runRemoteVerify(target) {
  const safeTarget = validateTarget(target);
  const mk = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', safeTarget, 'mktemp -d /tmp/hermes-harness-verify-XXXXXX'], {
    encoding: 'utf8',
  });
  if (mk.status !== 0) {
    throw new Error('Failed to create remote temp dir: ' + ((mk.stderr || mk.stdout || '').trim() || 'ssh exit ' + mk.status));
  }
  const remoteDir = (mk.stdout || '').trim();
  if (!/^\/tmp\/hermes-harness-verify-[A-Za-z0-9]+$/.test(remoteDir)) {
    throw new Error('Unexpected remote temp dir: ' + remoteDir);
  }

  const tar = spawnSync('tar', [
    '--exclude=.git',
    '--exclude=node_modules',
    '--exclude=*.cindy',
    '--exclude=._*',
    '-czf', '-', '.',
  ], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { COPYFILE_DISABLE: '1' }),
    maxBuffer: 64 * 1024 * 1024,
  });
  if (tar.status !== 0) {
    spawnSync('ssh', ['-o', 'BatchMode=yes', safeTarget, `rm -rf '${remoteDir}'`]);
    throw new Error('Failed to archive repository: ' + String(tar.stderr || 'tar exit ' + tar.status).trim());
  }

  const ssh = spawnSync('ssh', ['-o', 'BatchMode=yes', safeTarget, buildRemoteCommand(remoteDir)], {
    input: tar.stdout,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  return { ok: ssh.status === 0, status: ssh.status === null ? 1 : ssh.status, target: safeTarget };
}

function main() {
  const target = process.argv[2];
  if (!target || target === '-h' || target === '--help') {
    console.log('Usage: node scripts/remote-verify.cjs <user@host>');
    process.exit(target ? 0 : 1);
  }
  const res = runRemoteVerify(target);
  process.exit(res.status);
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error('remote-verify FAIL: ' + (err && err.message ? err.message : String(err)));
    process.exit(1);
  }
}

module.exports = {
  validateTarget,
  buildRemoteCommand,
  runRemoteVerify,
};
