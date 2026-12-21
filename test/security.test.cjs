'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const config = require('../node/config.cjs');

const ROOT = path.resolve(__dirname, '..');

function collectSourceFiles(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name.endsWith('.cindy')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectSourceFiles(full, out);
    else if (entry.isFile() && /\.(?:html|js|cjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('official locale policy: plugin UI language comes only from host /app-context', () => {
  const pattern = new RegExp('\\bnavigator\\.' + 'lan' + 'guages?' + '\\b');
  for (const file of collectSourceFiles(ROOT, [])) {
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), pattern, 'forbidden browser locale read: ' + path.relative(ROOT, file));
  }
  const settings = fs.readFileSync(path.join(ROOT, 'settings.js'), 'utf8');
  assert.ok(settings.includes("'/app-context'"));
  assert.ok(!settings.includes('Accept-Language'));
});

test('settings file is written atomically with owner-only permissions and no secrets', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-security-'));
  const file = path.join(dir, 'settings.json');
  const validated = config.validateConfig({ mode: 'local', profile: 'cindy', hermesPath: '' });
  assert.equal(validated.ok, true);
  config.writeConfig(validated.config, { settingsFile: file });
  const stat = fs.statSync(file);
  if (process.platform !== 'win32') {
    assert.equal(stat.mode & 0o777, 0o600);
  }
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!/token|secret|password|api[_-]?key/i.test(raw), 'settings file must not contain credential fields');
});

test('release-check script enforces manifest, locales, icon and locale policy', () => {
  const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'release-check.cjs')], {
    cwd: ROOT, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /release-check OK: hermes-harness@/);
});
