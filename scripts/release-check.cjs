#!/usr/bin/env node
'use strict';

/**
 * Official-plugin style preflight checks.
 * Runs before release packaging: manifest contract, four locales, READMEs,
 * icon bounds, host-driven locale policy and source security hygiene.
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const LOCALES = ['zh-CN', 'en', 'ja', 'ko'];
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const failures = [];
const check = (condition, message) => { if (!condition) failures.push(message); };

function readJson(rel, maxBytes) {
  const file = path.join(ROOT, rel);
  let stat;
  try { stat = fs.statSync(file); } catch { failures.push('missing file: ' + rel); return null; }
  if (maxBytes && stat.size > maxBytes) { failures.push(rel + ' exceeds ' + maxBytes + ' bytes'); return null; }
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { failures.push(rel + ' invalid JSON: ' + e.message); return null; }
}

function semver(value) {
  return typeof value === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value);
}

function nonEmpty(value, max) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

function collectFiles(dir, pattern, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name.endsWith('.cindy')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, pattern, out);
    else if (entry.isFile() && pattern.test(entry.name)) out.push(full);
  }
  return out;
}

function stripComments(source) {
  return source
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/.*$/gm, '$1 ');
}

const ghost = readJson('ghost.json', 256 * 1024);
const pkg = readJson('package.json', 64 * 1024);

if (ghost) {
  check(ghost.schemaVersion === 3, 'ghost.json schemaVersion must be 3');
  check(/^[a-z0-9][a-z0-9-]{0,31}$/.test(ghost.id || ''), 'invalid plugin id');
  check(semver(ghost.version), 'invalid plugin version');
  check(semver(ghost.minCindyVersion), 'invalid minCindyVersion');
  check(nonEmpty(ghost.name, 64), 'invalid plugin name');
  check(nonEmpty(ghost.description, 300), 'invalid plugin description');
  check(nonEmpty(ghost.whenToUse, 300), 'invalid plugin whenToUse');
  check(typeof ghost.releaseNotes === 'string' && ghost.releaseNotes.trim().length > 0, 'releaseNotes must be a non-empty string');
  check(typeof ghost.releaseNotes === 'string' && ghost.releaseNotes.trim().startsWith(ghost.version), 'releaseNotes must start with the current version');
  check(ghost.launch === 'resident' || ghost.launch === 'on-demand', 'invalid launch mode');
  check(Array.isArray(ghost.tools) && ghost.tools.length > 0 && ghost.tools.length <= 16, 'tools must contain 1-16 entries');
  const toolNames = [];
  for (const tool of Array.isArray(ghost.tools) ? ghost.tools : []) {
    check(/^[a-z][a-z0-9_-]{0,63}$/.test(tool.name || ''), 'invalid tool name: ' + tool.name);
    check(!toolNames.includes(tool.name), 'duplicate tool name: ' + tool.name);
    check(nonEmpty(tool.description, 1024), 'invalid tool description: ' + tool.name);
    toolNames.push(tool.name);
  }
  check(ghost.locales && typeof ghost.locales === 'object', 'ghost.locales mapping missing');
  check(JSON.stringify(Object.keys(ghost.locales || {}).sort()) === JSON.stringify([...LOCALES].sort()), 'ghost.locales must provide exactly ' + LOCALES.join(', '));
  check(ghost.readme && typeof ghost.readme === 'object', 'ghost.readme mapping missing');
  check(JSON.stringify(Object.keys(ghost.readme || {}).sort()) === JSON.stringify([...LOCALES].sort()), 'ghost.readme must provide exactly ' + LOCALES.join(', '));
  check(Array.isArray(ghost.harnesses) && ghost.harnesses.length > 0, 'harnesses missing');
  for (const harness of Array.isArray(ghost.harnesses) ? ghost.harnesses : []) {
    for (const lang of LOCALES) {
      check(nonEmpty(harness.locales && harness.locales[lang] && harness.locales[lang].name, 64), 'harness locale name missing: ' + lang);
      check(nonEmpty(harness.locales && harness.locales[lang] && harness.locales[lang].description, 300), 'harness locale description missing: ' + lang);
    }
  }
  const bindings = (ghost.node && Array.isArray(ghost.node.secretBindings)) ? ghost.node.secretBindings : [];
  for (const lang of LOCALES) {
    const rel = ghost.locales && ghost.locales[lang];
    if (!rel) continue;
    const data = readJson(rel, 64 * 1024);
    if (!data) continue;
    for (const key of Object.keys(data)) {
      check(['name', 'description', 'whenToUse', 'tools', 'node'].includes(key), rel + ' unknown field: ' + key);
      check(!RESERVED_KEYS.has(key), rel + ' reserved key: ' + key);
    }
    check(nonEmpty(data.name, 64), rel + '.name invalid');
    check(nonEmpty(data.description, 300), rel + '.description invalid');
    check(nonEmpty(data.whenToUse, 300), rel + '.whenToUse invalid');
    check(data.releaseNotes === undefined, rel + ' must not contain releaseNotes');
    const localeTools = Object.keys((data.tools && typeof data.tools === 'object') ? data.tools : {});
    check(JSON.stringify(localeTools.sort()) === JSON.stringify([...toolNames].sort()), rel + '.tools must match manifest tools');
    for (const name of toolNames) {
      if (!data.tools || !data.tools[name]) continue;
      check(nonEmpty(data.tools[name].description, 1024), rel + '.tools.' + name + '.description invalid');
    }
    const localeBindings = Object.keys((data.node && data.node.secretBindings && typeof data.node.secretBindings === 'object') ? data.node.secretBindings : {});
    const expectedBindings = bindings.map((b) => b && b.key).filter(Boolean);
    check(JSON.stringify(localeBindings.sort()) === JSON.stringify([...expectedBindings].sort()), rel + '.node.secretBindings must match manifest bindings');
    for (const binding of bindings) {
      const localized = data.node && data.node.secretBindings && data.node.secretBindings[binding.key];
      if (!localized) continue;
      check(nonEmpty(localized.label, 64), rel + '.node.secretBindings.' + binding.key + '.label invalid');
      if (binding.hint) check(nonEmpty(localized.hint, 200), rel + '.node.secretBindings.' + binding.key + '.hint invalid');
    }
  }
  const REQUIRED_DOC_MARKERS = [
    'hermes_status', 'config.yaml', 'model-cache.json', 'sync-history.json',
    'diagnostics-history.json', 'backups/<profile>/', '/app-context', 'npm run release-check',
  ];
  for (const lang of LOCALES) {
    const rel = ghost.readme && ghost.readme[lang];
    const file = rel ? path.join(ROOT, rel) : '';
    let ok = false;
    let text = '';
    try {
      const st = fs.statSync(file);
      ok = st.isFile() && st.size > 1024 && st.size <= 128 * 1024;
      if (ok) text = fs.readFileSync(file, 'utf8');
    } catch { /* missing */ }
    check(ok, 'readme missing or out of bounds: ' + lang);
    for (const marker of REQUIRED_DOC_MARKERS) {
      check(text.includes(marker), 'readme ' + lang + ' missing synced marker: ' + marker);
    }
  }
  const iconRel = ghost.icon || '';
  const iconFile = iconRel ? path.join(ROOT, iconRel) : '';
  let iconOk = false;
  try {
    const st = fs.statSync(iconFile);
    const head = Buffer.alloc(24);
    const fd = fs.openSync(iconFile, 'r');
    fs.readSync(fd, head, 0, 24, 0);
    fs.closeSync(fd);
    const png = head.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const width = head.readUInt32BE(16);
    const height = head.readUInt32BE(20);
    iconOk = st.isFile() && st.size <= 180 * 1024 && png && width === height && width >= 64;
  } catch { /* missing */ }
  check(iconOk, 'icon must be a square PNG <= 180 KiB');
}

if (ghost && pkg) {
  check(pkg.version === ghost.version, 'package.json version must equal ghost.json version');
  check(pkg.scripts && pkg.scripts.verify && pkg.scripts.test && pkg.scripts.check && pkg.scripts['release-check'], 'package.json missing verification scripts');
}

// Official localization policy: UI language comes from the host (/app-context), never browser/OS.
const sourceFiles = collectFiles(ROOT, /\.(?:html|js|cjs)$/, []);
const localeReadPattern = new RegExp('\\bnavigator\\.' + 'lan' + 'guages?' + '\\b');
for (const file of sourceFiles) {
  const text = stripComments(fs.readFileSync(file, 'utf8'));
  check(!localeReadPattern.test(text), 'browser locale read forbidden: ' + path.relative(ROOT, file));
}
const settingsSource = fs.readFileSync(path.join(ROOT, 'settings.js'), 'utf8');
check(settingsSource.includes("'/app-context'"), 'settings page must read host locale from /app-context');
const cssText = stripComments(settingsSource);
check(!/https?:\/\/[^'"\s]+@/.test(cssText), 'settings source contains URL credentials');
check(!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(cssText), 'settings source contains private key');

// Generic-product hygiene: production source must not hardcode personal vendors, domains or LAN IPs.
const personalHardcodePattern = /\bnewapi\b|m\.7mars\.com|10\.1\.1\.\d+|\bdraco\b/i;
for (const file of sourceFiles) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  if (rel.startsWith('test/') || rel.startsWith('scripts/')) continue;
  const text = stripComments(fs.readFileSync(file, 'utf8'));
  check(!personalHardcodePattern.test(text), 'production source contains personal/vendor hardcode: ' + rel);
}

// Optional staged release directory check.
const pkgDirArg = process.argv.indexOf('--package-dir');
if (pkgDirArg >= 0) {
  const dir = process.argv[pkgDirArg + 1];
  if (!dir || !fs.existsSync(dir)) failures.push('--package-dir path not found');
  else {
    const entries = fs.readdirSync(dir);
    check(!entries.includes('test') && !entries.includes('.git'), 'release package must not contain test/ or .git/');
    check(!entries.some((name) => name.endsWith('.cindy')), 'release package must not contain nested .cindy archive');
    const appleDouble = collectFiles(dir, /^\._/, []);
    check(appleDouble.length === 0, 'release package must not contain ._* AppleDouble files: ' + appleDouble.map((f) => path.relative(dir, f)).join(', '));
    for (const required of ['ghost.json', 'main.js', 'settings.html', 'settings.js', 'hermes-acp.js', 'assets/icon.png', 'locales/en.json', 'README.md']) {
      check(fs.existsSync(path.join(dir, required)), 'release package missing ' + required);
    }
  }
}

if (failures.length) {
  for (const failure of failures) console.error('release-check FAIL: ' + failure);
  process.exit(1);
}
console.log('release-check OK: ' + (ghost ? ghost.id + '@' + ghost.version : 'unknown') + ' — manifest, locales, readmes, icon, locale policy');
