'use strict';

/**
 * Persistent, redacted provider-sync history.
 * History entries never contain credentials or raw Hermes config content.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const paths = require('./paths.cjs');
const { redactSensitiveText } = require('./diagnostics-report.cjs');

const HISTORY_VERSION = 1;
const MAX_ENTRIES = 20;
const MAX_TEXT = 200;
const SCOPES = new Set(['url', 'url+models', 'full']);

function historyFile(options) {
  if (options && options.historyFile) return options.historyFile;
  return path.join(paths.pluginDataDir(options || {}), 'sync-history.json');
}

function nowOf(options) {
  return options && typeof options.now === 'number' && Number.isFinite(options.now) ? options.now : Date.now();
}

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return redactSensitiveText(value).trim().slice(0, max || MAX_TEXT);
}

function sanitizeEntry(entry) {
  const input = entry && typeof entry === 'object' ? entry : {};
  const out = {
    at: typeof input.at === 'number' && Number.isFinite(input.at) ? input.at : nowOf({}),
    ok: input.ok === true,
    providerId: cleanText(input.providerId, 64),
    profile: cleanText(input.profile, 64),
    scope: SCOPES.has(input.scope) ? input.scope : '',
    changed: input.changed === true,
    changesCount: Number.isFinite(input.changesCount) && input.changesCount > 0 ? Math.floor(input.changesCount) : 0,
    warnings: Array.isArray(input.warnings)
      ? input.warnings.map((w) => cleanText(String(w), 80)).filter(Boolean).slice(0, 8)
      : [],
    auto: input.auto === true,
    autoSource: cleanText(input.autoSource, 64),
    baseUrl: cleanText(input.baseUrl, 300),
    error: cleanText(input.error, MAX_TEXT),
  };
  if (typeof input.durationMs === 'number' && Number.isFinite(input.durationMs) && input.durationMs >= 0) {
    out.durationMs = Math.min(Math.floor(input.durationMs), 600000);
  }
  if (input.backup) out.backup = cleanText(String(input.backup), 120);
  return out;
}

function validEntry(entry) {
  return !!(entry && typeof entry === 'object'
    && typeof entry.at === 'number' && Number.isFinite(entry.at)
    && typeof entry.ok === 'boolean');
}

function readHistory(options) {
  const file = historyFile(options);
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { version: HISTORY_VERSION, entries: [] }; }
  if (!parsed || typeof parsed !== 'object' || parsed.version !== HISTORY_VERSION || !Array.isArray(parsed.entries)) {
    return { version: HISTORY_VERSION, entries: [] };
  }
  const entries = parsed.entries.filter(validEntry).map(sanitizeEntry).slice(0, MAX_ENTRIES);
  return { version: HISTORY_VERSION, entries };
}

function writeHistory(history, options) {
  const file = historyFile(options);
  const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const entries = (history && Array.isArray(history.entries) ? history.entries : []).slice(0, MAX_ENTRIES);
    fs.writeFileSync(tmp, JSON.stringify({ version: HISTORY_VERSION, entries }) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
    return true;
  } catch {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    return false;
  }
}

function recordSync(entry, options) {
  const safe = sanitizeEntry(entry);
  if (!entry || typeof entry.at !== 'number') safe.at = nowOf(options);
  const history = readHistory(options);
  history.entries.unshift(safe);
  history.entries = history.entries.slice(0, MAX_ENTRIES);
  writeHistory(history, options);
  return safe;
}

function listHistory(options) {
  return readHistory(options).entries.slice();
}

function clearHistory(options) {
  writeHistory({ version: HISTORY_VERSION, entries: [] }, options);
  return { ok: true, entries: [] };
}

module.exports = {
  HISTORY_VERSION,
  MAX_ENTRIES,
  historyFile,
  sanitizeEntry,
  readHistory,
  writeHistory,
  recordSync,
  listHistory,
  clearHistory,
};
