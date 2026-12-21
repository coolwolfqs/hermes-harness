'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { shouldExclude, stageRelease } = require('../scripts/stage-release.cjs');
const { validateTarget, buildRemoteCommand } = require('../scripts/remote-verify.cjs');

const ROOT = path.resolve(__dirname, '..');

function walkFiles(dir, base, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(base, full).replace(/\\/g, '/');
    if (entry.isDirectory()) walkFiles(full, base, out);
    else out.push(rel);
  }
  return out;
}

test('stage-release excludes dev, git, archive and hidden entries', () => {
  for (const name of ['test', '.git', 'node_modules', '.DS_Store', '.env', 'hermes-harness-1.14.1.cindy']) {
    assert.equal(shouldExclude(name), true, 'expected excluded: ' + name);
  }
  for (const name of ['ghost.json', 'main.js', 'node', 'locales', 'assets', 'scripts', 'README.md']) {
    assert.equal(shouldExclude(name), false, 'expected included: ' + name);
  }
});

test('stage-release filters nested trees and refuses unsafe output directories', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-stage-test-'));
  const src = path.join(base, 'src');
  const out = path.join(base, 'out');
  try {
    fs.mkdirSync(path.join(src, 'node'), { recursive: true });
    fs.mkdirSync(path.join(src, 'test'), { recursive: true });
    fs.mkdirSync(path.join(src, '.git'), { recursive: true });
    fs.mkdirSync(path.join(src, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(src, 'ghost.json'), '{}');
    fs.writeFileSync(path.join(src, 'node', 'worker.cjs'), '// ok');
    fs.writeFileSync(path.join(src, 'node', '.hidden'), 'skip');
    fs.writeFileSync(path.join(src, 'node', 'nested.cindy'), 'skip');
    fs.writeFileSync(path.join(src, 'test', 'skip.test.cjs'), 'skip');
    fs.writeFileSync(path.join(src, '.git', 'HEAD'), 'skip');
    fs.writeFileSync(path.join(src, 'node_modules', 'pkg', 'index.js'), 'skip');
    fs.writeFileSync(path.join(src, 'old.cindy'), 'skip');
    fs.writeFileSync(path.join(src, '.DS_Store'), 'skip');

    const res = stageRelease({ sourceDir: src, outDir: out, skipCheck: true });
    assert.equal(res.ok, true);
    assert.equal(res.fileCount, 2);
    assert.deepEqual(walkFiles(out, out, []).sort(), ['ghost.json', 'node/worker.cjs']);

    assert.throws(
      () => stageRelease({ sourceDir: src, outDir: path.join(src, 'inside'), skipCheck: true }),
      /outside source directory/,
    );
    assert.throws(
      () => stageRelease({ sourceDir: src, outDir: out, skipCheck: true }),
      /must be empty/,
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('stage-release produces a verified clean package for the repository', () => {
  const res = stageRelease({ sourceDir: ROOT });
  try {
    assert.equal(res.ok, true);
    assert.ok(res.fileCount > 10);
    const files = walkFiles(res.outDir, res.outDir, []);
    assert.ok(files.includes('ghost.json'));
    assert.ok(files.includes('main.js'));
    assert.ok(files.includes('hermes-acp.js'));
    assert.ok(files.includes('assets/icon.png'));
    assert.ok(!files.some((f) => f === 'test' || f.startsWith('test/')));
    assert.ok(!files.some((f) => f === '.git' || f.startsWith('.git/')));
    assert.ok(!files.some((f) => f.endsWith('.cindy')));
    assert.ok(!files.some((f) => path.basename(f).startsWith('._')));
  } finally {
    fs.rmSync(res.outDir, { recursive: true, force: true });
  }
});

test('remote-verify validates SSH targets and cleans up remote temp dir', () => {
  assert.equal(validateTarget('root@10.1.1.55'), 'root@10.1.1.55');
  assert.equal(validateTarget('user@[::1]'), 'user@[::1]');
  assert.throws(() => validateTarget('-oProxyCommand=bad'), /Invalid SSH target/);
  assert.throws(() => validateTarget('root@host;id'), /Invalid SSH target/);
  const cmd = buildRemoteCommand('/tmp/hermes-harness-verify-abc123');
  assert.ok(cmd.includes("find '/tmp/hermes-harness-verify-abc123' -name '._*' -delete"));
  assert.ok(cmd.includes("rm -rf '/tmp/hermes-harness-verify-abc123'"));
});
