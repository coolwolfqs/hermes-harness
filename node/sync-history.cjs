'use strict';

/**
 * Persistent, redacted provider-sync history.
 * History entries never contain credentials or raw Hermes config content.
 *
 * Consecutive identical successful no-change syncs are merged into one entry
 * with repeatCount/firstAt/lastAt so real changes and failures stay visible in
 * the rolling window. Version 1 files are still readable and are upgraded to
 * version 2 on the next write.
 */

const fs = require('node:fs');
const path = require('node:path');
const paths = require('./paths.cjs');
const { redactSensitiveText } = require('./diagnostics-report.cjs');
const { writeFileAtomicSync } = require('./fs-atomic.cjs');

const HISTORY_VERSION = 2;
const LEGACY_VERSION = 1;
const MAX_ENTRIES = 20;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_TEXT = 200;
const MAX_REPEAT = 1000000;
const SCOPES = new Set(['url', 'url+models', 'full']);

function historyFile(options) {
  if (options && options.historyFile) return options.historyFile;
  return path.join(paths.pluginDataDir(options || {}), 'sync-history.json');
}

function nowOf(options) {
  return options && typeof options.now === 'number' && Number.isFinite(options.now) ? options.now : Date.now();
}

function validTime(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return redactSensitiveText(value).trim().slice(0, max || MAX_TEXT);
}

function cleanId(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return /^[A-Za-z0-9._-]{1,64}$/.test(trimmed) ? trimmed : '';
}

function sanitizeEntry(entry, now) {
  const input = entry && typeof entry === 'object' ? entry : {};
  const fallback = validTime(now) ? now : nowOf({});
  const at = validTime(input.at) ? input.at : fallback;
  const firstAt = validTime(input.firstAt) && input.firstAt <= at ? input.firstAt : at;
  const repeatRaw = Number.isFinite(input.repeatCount) && input.repeatCount >= 1 ? Math.floor(input.repeatCount) : 1;
  const out = {
    at,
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
    repeatCount: Math.min(Math.max(repeatRaw, 1), MAX_REPEAT),
    firstAt,
    lastAt: at,
  };
  const opId = cleanId(input.operationId);
  if (opId) out.operationId = opId;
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

function emptyHistory() {
  return { version: HISTORY_VERSION, entries: [] };
}

/**
 * Collapse adjacent mergeable entries with the same signature. Existing v1
 * files containing repeated no-change successes are compacted on read, then
 * persisted as v2 on the next write.
 */
function compactEntries(entries) {
  const out = [];
  for (const entry of entries) {
    const last = out[out.length - 1];
    if (last && isMergeable(last) && isMergeable(entry) && mergeSignature(last) === mergeSignature(entry)) {
      const newerAt = Math.max(last.at, entry.at);
      const olderAt = Math.min(last.firstAt || last.at, entry.firstAt || entry.at);
      const merged = Object.assign({}, last, {
        at: newerAt,
        lastAt: newerAt,
        firstAt: olderAt,
        repeatCount: Math.min((last.repeatCount || 1) + (entry.repeatCount || 1), MAX_REPEAT),
      });
      out[out.length - 1] = merged;
    } else {
      out.push(entry);
    }
  }
  return out;
}

function readHistory(options) {
  const file = historyFile(options);
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return emptyHistory();
  } catch {
    return emptyHistory();
  }
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return emptyHistory(); }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.entries)
    || (parsed.version !== HISTORY_VERSION && parsed.version !== LEGACY_VERSION)) {
    return emptyHistory();
  }
  const sanitized = parsed.entries.filter(validEntry).map((entry) => sanitizeEntry(entry)).slice(0, MAX_ENTRIES);
  const entries = compactEntries(sanitized).slice(0, MAX_ENTRIES);
  return { version: HISTORY_VERSION, entries };
}

function writeHistory(history, options) {
  const file = historyFile(options);
  try {
    const entries = (history && Array.isArray(history.entries) ? history.entries : []).slice(0, MAX_ENTRIES);
    writeFileAtomicSync(file, JSON.stringify({ version: HISTORY_VERSION, entries }) + '\n', { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Only successful syncs that changed nothing, carried no warnings, produced no
 * backup and reported no error may be coalesced with the previous entry.
 */
function isMergeable(entry) {
  return !!(entry
    && entry.ok === true
    && entry.changed !== true
    && entry.changesCount === 0
    && (!Array.isArray(entry.warnings) || entry.warnings.length === 0)
    && !entry.error
    && !entry.backup);
}

function mergeSignature(entry) {
  return JSON.stringify([
    entry.ok === true,
    entry.providerId || '',
    entry.profile || '',
    entry.scope || '',
    entry.changed === true,
    entry.changesCount || 0,
    entry.auto === true,
    entry.autoSource || '',
    entry.baseUrl || '',
    Array.isArray(entry.warnings) ? entry.warnings : [],
    entry.error || '',
    entry.backup || '',
  ]);
}

function recordSync(entry, options) {
  const safe = sanitizeEntry(entry, nowOf(options));
  const history = readHistory(options);
  const last = history.entries[0];
  if (last && isMergeable(last) && isMergeable(safe) && mergeSignature(last) === mergeSignature(safe)) {
    const merged = Object.assign({}, last, {
      at: safe.at,
      lastAt: safe.at,
      firstAt: last.firstAt || last.at,
      repeatCount: Math.min((last.repeatCount || 1) + 1, MAX_REPEAT),
    });
    if (safe.operationId) merged.operationId = safe.operationId;
    if (safe.durationMs !== undefined) merged.durationMs = safe.durationMs;
    history.entries[0] = merged;
    writeHistory(history, options);
    return merged;
  }
  history.entries.unshift(safe);
  history.entries = history.entries.slice(0, MAX_ENTRIES);
  writeHistory(history, options);
  return safe;
}

function listHistory(options) {
  return readHistory(options).entries.slice();
}

function clearHistory(options) {
  writeHistory(emptyHistory(), options);
  return { ok: true, entries: [] };
}

module.exports = {
  HISTORY_VERSION,
  LEGACY_VERSION,
  MAX_ENTRIES,
  MAX_FILE_BYTES,
  historyFile,
  sanitizeEntry,
  readHistory,
  writeHistory,
  isMergeable,
  mergeSignature,
  compactEntries,
  recordSync,
  listHistory,
  clearHistory,
};
