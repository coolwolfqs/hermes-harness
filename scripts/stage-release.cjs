#!/usr/bin/env node
'use strict';

/**
 * Create a clean staging directory for Cindy plugin packaging.
 * Excludes test/, .git/, node_modules/, *.cindy archives, and dotfiles,
 * then validates the staged output with scripts/release-check.cjs.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const EXCLUDED_NAMES = new Set(['test', '.git', 'node_modules', '.DS_Store']);

function shouldExclude(name) {
  if (!name) return true;
  if (EXCLUDED_NAMES.has(name)) return true;
  if (name.startsWith('.')) return true;
  if (name.endsWith('.cindy')) return true;
  return false;
}

function copyFiltered(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  let count = 0;
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (shouldExclude(entry.name)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      count += copyFiltered(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
      count += 1;
    }
  }
  return count;
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function parseArgs(argv) {
  const opts = {
    sourceDir: ROOT,
    outDir: '',
    skipCheck: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--source-dir' && argv[i + 1]) {
      opts.sourceDir = path.resolve(argv[++i]);
    } else if (arg === '--out' && argv[i + 1]) {
      opts.outDir = path.resolve(argv[++i]);
    } else if (arg === '--skip-check') {
      opts.skipCheck = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else {
      throw new Error('Unknown argument: ' + arg);
    }
  }
  return opts;
}

function stageRelease(options) {
  const sourceDir = path.resolve((options && options.sourceDir) || ROOT);
  if (!fs.existsSync(sourceDir) || !fs.statSync(sourceDir).isDirectory()) {
    throw new Error('Source directory not found: ' + sourceDir);
  }
  const hasOut = Boolean(options && options.outDir);
  const outDir = hasOut
    ? path.resolve(options.outDir)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-stage-'));
  if (isInside(outDir, sourceDir)) {
    throw new Error('Output directory must be outside source directory: ' + outDir);
  }
  if (hasOut && fs.existsSync(outDir) && fs.readdirSync(outDir).length > 0) {
    throw new Error('Output directory must be empty: ' + outDir);
  }

  let fileCount = 0;
  try {
    fileCount = copyFiltered(sourceDir, outDir);
    if (!(options && options.skipCheck)) {
      const checkScript = path.join(ROOT, 'scripts', 'release-check.cjs');
      const result = spawnSync(process.execPath, [checkScript, '--package-dir', outDir], {
        cwd: ROOT,
        encoding: 'utf8',
      });
      if (result.status !== 0) {
        const detail = ((result.stderr || '') + (result.stdout || '')).trim();
        throw new Error('release-check failed for staged package' + (detail ? ':\n' + detail : ''));
      }
    }
  } catch (err) {
    if (!hasOut) {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
    throw err;
  }

  return { ok: true, sourceDir, outDir, fileCount };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node scripts/stage-release.cjs [--source-dir <dir>] [--out <dir>] [--skip-check] [--json]');
    return;
  }
  const res = stageRelease(opts);
  if (opts.json) {
    console.log(JSON.stringify(res));
  } else {
    console.log('stage-release OK: ' + res.outDir + ' (' + res.fileCount + ' files)');
  }
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error('stage-release FAIL: ' + (err && err.message ? err.message : String(err)));
    process.exit(1);
  }
}

module.exports = {
  EXCLUDED_NAMES,
  shouldExclude,
  stageRelease,
};
