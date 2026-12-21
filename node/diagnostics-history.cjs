'use strict';

/** Persistent redacted diagnostics history (newest 10 runs). */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const paths = require('./paths.cjs');
const { redactSensitiveText } = require('./diagnostics-report.cjs');
const { writeFileAtomicSync } = require('./fs-atomic.cjs');

const VERSION = 1;
const MAX_ENTRIES = 10;
const MAX_REPORT_BYTES = 64 * 1024;

function historyFile(options) {
  if (options && options.historyFile) return options.historyFile;
  return path.join(paths.pluginDataDir(options || {}), 'diagnostics-history.json');
}

function clean(value, max) {
  return redactSensitiveText(typeof value === 'string' ? value : String(value == null ? '' : value)).trim().slice(0, max || 200);
}

function cleanId(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return /^[A-Za-z0-9._-]{1,64}$/.test(trimmed) ? trimmed : '';
}

function sanitizeRelatedSync(value) {
  if (!value || typeof value !== 'object') return null;
  const opId = cleanId(value.operationId);
  if (!opId && typeof value.at !== 'number') return null;
  const out = {
    ok: value.ok === true,
    providerId: clean(value.providerId || '', 64),
    scope: clean(value.scope || '', 16),
    changed: value.changed === true,
    error: clean(value.error || '', 200),
  };
  if (opId) out.operationId = opId;
  if (typeof value.at === 'number' && Number.isFinite(value.at)) out.at = value.at;
  return out;
}

function sanitize(entry) {
  const input = entry && typeof entry === 'object' ? entry : {};
  const report = clean(input.report || '', MAX_REPORT_BYTES);
  const out = {
    at: typeof input.at === 'number' && Number.isFinite(input.at) ? input.at : Date.now(),
    ok: input.ok === true,
    mode: clean(input.mode || '', 16),
    target: clean(input.target || '', 200),
    pluginVersion: clean(input.pluginVersion || '', 32),
    issueCount: Number.isFinite(input.issueCount) && input.issueCount > 0 ? Math.floor(input.issueCount) : 0,
    suggestionCount: Number.isFinite(input.suggestionCount) && input.suggestionCount > 0 ? Math.floor(input.suggestionCount) : 0,
    error: clean(input.error || '', 200),
    report,
  };
  const opId = cleanId(input.operationId);
  if (opId) out.operationId = opId;
  const relatedSyncId = cleanId(input.relatedSyncId);
  if (relatedSyncId) out.relatedSyncId = relatedSyncId;
  const relatedSync = sanitizeRelatedSync(input.relatedSync);
  if (relatedSync) {
    out.relatedSync = relatedSync;
    if (!out.relatedSyncId && relatedSync.operationId) out.relatedSyncId = relatedSync.operationId;
  }
  return out;
}

function read(options) {
  const file = historyFile(options);
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { version: VERSION, entries: [] }; }
  if (!parsed || typeof parsed !== 'object' || parsed.version !== VERSION || !Array.isArray(parsed.entries)) {
    return { version: VERSION, entries: [] };
  }
  return { version: VERSION, entries: parsed.entries.filter((e) => e && typeof e === 'object' && typeof e.at === 'number').map(sanitize).slice(0, MAX_ENTRIES) };
}

function write(history, options) {
  const file = historyFile(options);
  const entries = (history && Array.isArray(history.entries) ? history.entries : []).slice(0, MAX_ENTRIES);
  try {
    writeFileAtomicSync(file, JSON.stringify({ version: VERSION, entries }) + '\n', { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

function record(entry, options) {
  const safe = sanitize(entry);
  if (!entry || typeof entry.at !== 'number') safe.at = Date.now();
  const history = read(options);
  history.entries.unshift(safe);
  history.entries = history.entries.slice(0, MAX_ENTRIES);
  write(history, options);
  return safe;
}

function list(options) {
  return read(options).entries.slice();
}

function clear(options) {
  write({ version: VERSION, entries: [] }, options);
  return { ok: true, entries: [] };
}

module.exports = { VERSION, MAX_ENTRIES, historyFile, sanitize, record, list, clear };
