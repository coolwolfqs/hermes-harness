#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const args = new Set(process.argv.slice(2));
const checkOnly = args.has('--check-only');
const testsOnly = args.has('--tests-only');

function collectSources(dir, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'assets') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSources(full, out);
    } else if (entry.isFile() && /\.(?:c?js)$/.test(entry.name)) {
      out.push(full);
    }
  }
}

function runNode(nodeArgs, options) {
  return spawnSync(process.execPath, nodeArgs, Object.assign({ cwd: ROOT }, options || {}));
}

if (!testsOnly) {
  const sources = [];
  collectSources(ROOT, sources);
  sources.sort();
  for (const file of sources) {
    const result = runNode(['--check', file], { encoding: 'utf8' });
    if (result.status !== 0) {
      process.stderr.write('syntax check failed: ' + path.relative(ROOT, file) + '\n');
      if (result.stdout) process.stderr.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
      process.exit(result.status || 1);
    }
  }
  console.log('syntax OK: ' + sources.length + ' files');
}

if (!checkOnly) {
  const testDir = path.join(ROOT, 'test');
  const tests = fs.readdirSync(testDir).filter((name) => /\.test\.cjs$/.test(name)).sort()
    .map((name) => path.join(testDir, name));
  if (!tests.length) {
    console.error('no test files found');
    process.exit(1);
  }
  const result = runNode(['--test'].concat(tests), { stdio: 'inherit' });
  process.exit(result.status === null ? 1 : result.status);
}
