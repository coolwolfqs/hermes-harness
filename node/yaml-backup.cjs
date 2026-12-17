'use strict';

/**
 * Rolling YAML backups for Hermes profile config.yaml writes.
 * Backups live under the plugin data directory in backups/<profile>/ and
 * are written atomically with mode 0600. File names are strict and sorted.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const paths = require('./paths.cjs');

const MAX_BACKUPS = 10;
const MAX_BYTES = 4 * 1024 * 1024;
const PROFILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const NAME_RE = /^\d{8}-\d{6}-\d{3}-[a-f0-9]{6}\.yaml$/;

function backupsRoot(profile, options) {
  const name = String(profile || 'default');
  if (!PROFILE_RE.test(name)) return null;
  const baseDir = (options && options.dataDir) || paths.pluginDataDir(options || {});
  return path.join(baseDir, 'backups', name);
}

function timestampFor(date) {
  const d = date instanceof Date ? date : new Date();
  const pad = (n, width) => String(n).padStart(width || 2, '0');
  return d.getFullYear()
    + pad(d.getMonth() + 1)
    + pad(d.getDate()) + '-'
    + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + '-'
    + pad(d.getMilliseconds(), 3);
}

function backupName(date) {
  return timestampFor(date) + '-' + crypto.randomBytes(3).toString('hex') + '.yaml';
}

function prune(profile, options) {
  const dir = backupsRoot(profile, options);
  if (!dir) return 0;
  let entries;
  try { entries = fs.readdirSync(dir); } catch { return 0; }
  const max = options && typeof options.maxBackups === 'number' && options.maxBackups > 0
    ? Math.floor(options.maxBackups) : MAX_BACKUPS;
  const files = entries.filter((name) => NAME_RE.test(name)).sort().reverse();
  let removed = 0;
  for (const name of files.slice(max)) {
    try { fs.unlinkSync(path.join(dir, name)); removed += 1; } catch { /* ignore */ }
  }
  return removed;
}

function createBackup(profile, text, options) {
  const dir = backupsRoot(profile, options);
  if (!dir) return { ok: false, error: 'invalid-profile' };
  if (typeof text !== 'string') return { ok: false, error: 'invalid-config-text' };
  if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) return { ok: false, error: 'config-too-large' };
  const name = backupName(options && options.now instanceof Date ? options.now : new Date());
  const file = path.join(dir, name);
  const tmp = file + '.' + process.pid + '.tmp';
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    try { fs.chmodSync(tmp, 0o600); } catch { /* best effort */ }
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    return { ok: false, error: 'backup-failed', message: String((e && e.message) || e).slice(0, 200) };
  }
  prune(profile, options);
  let stat = null;
  try { stat = fs.statSync(file); } catch { /* ignore */ }
  return {
    ok: true,
    name,
    profile: String(profile || 'default'),
    size: stat ? stat.size : Buffer.byteLength(text, 'utf8'),
    createdAt: stat ? Math.round(stat.mtimeMs) : Date.now(),
  };
}

function listBackups(profile, options) {
  const dir = backupsRoot(profile, options);
  if (!dir) return { ok: false, error: 'invalid-profile' };
  let entries;
  try { entries = fs.readdirSync(dir); } catch { return { ok: true, profile: String(profile || 'default'), backups: [] }; }
  const backups = [];
  for (const name of entries.filter((n) => NAME_RE.test(n)).sort().reverse()) {
    let stat;
    try { stat = fs.statSync(path.join(dir, name)); } catch { continue; }
    if (!stat.isFile() || stat.size > MAX_BYTES) continue;
    backups.push({ name, profile: String(profile || 'default'), size: stat.size, createdAt: Math.round(stat.mtimeMs) });
  }
  return { ok: true, profile: String(profile || 'default'), backups };
}

function readBackup(profile, name, options) {
  const dir = backupsRoot(profile, options);
  if (!dir) return { ok: false, error: 'invalid-profile' };
  if (typeof name !== 'string' || !NAME_RE.test(name)) return { ok: false, error: 'invalid-backup' };
  const file = path.join(dir, name);
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return { ok: false, error: 'backup-not-found' };
    if (stat.size > MAX_BYTES) return { ok: false, error: 'config-too-large' };
    const text = fs.readFileSync(file, 'utf8');
    if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) return { ok: false, error: 'config-too-large' };
    return { ok: true, name, profile: String(profile || 'default'), text, size: stat.size, createdAt: Math.round(stat.mtimeMs) };
  } catch {
    return { ok: false, error: 'backup-not-found' };
  }
}

module.exports = {
  MAX_BACKUPS,
  MAX_BYTES,
  backupName,
  backupsRoot,
  prune,
  createBackup,
  listBackups,
  readBackup,
};
