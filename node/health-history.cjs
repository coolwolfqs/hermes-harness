'use strict';

/**
 * Persistent, redacted connection-health history.
 *
 * Records only meaningful health transitions (newest 20). Identical
 * consecutive states are not appended again. The file never contains tokens,
 * profile config text, URLs with credentials or raw exception messages.
 */

const fs = require('node:fs');
const paths = require('./paths.cjs');
const { redactSensitiveText } = require('./diagnostics-report.cjs');
const { writeFileAtomicSync } = require('./fs-atomic.cjs');

const VERSION = 1;
const MAX_ENTRIES = 20;
const MAX_FILE_BYTES = 256 * 1024;
const STATES = new Set(['healthy', 'degraded', 'blocked', 'unknown']);
const COMPONENT_STATES = new Set(['healthy', 'degraded', 'blocked', 'unknown', 'drift', 'skipped']);
const MODES = new Set(['local', 'ssh', 'http']);
const COMPONENTS = Object.freeze(['hermes', 'profile', 'gateway', 'modelCache', 'providerSync', 'updateLock']);
const DRIFT_KINDS = new Set(['baseUrl', 'models', 'defaultModel']);

function historyFile(options) {
  if (options && options.historyFile) return options.historyFile;
  return paths.healthHistoryFilePath(options || {});
}

function clean(value, max) {
  return redactSensitiveText(typeof value === 'string' ? value : String(value == null ? '' : value))
    .trim().slice(0, max || 200);
}

function cleanCode(value, max) {
  const text = clean(value, max || 80);
  return /^[a-zA-Z0-9._-]+$/.test(text) ? text : '';
}

function validTime(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function sanitizeComponents(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = {};
  for (const key of COMPONENTS) {
    const raw = src[key];
    const state = raw && typeof raw === 'object' ? raw.state : raw;
    if (typeof state === 'string' && COMPONENT_STATES.has(state)) out[key] = state;
  }
  return out;
}

function sanitizeDriftKinds(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const item of input) {
    if (typeof item === 'string' && DRIFT_KINDS.has(item) && !out.includes(item)) out.push(item);
  }
  return out;
}

function sanitizeEntry(entry) {
  const input = entry && typeof entry === 'object' ? entry : {};
  const state = typeof input.state === 'string' && STATES.has(input.state) ? input.state : 'unknown';
  const mode = typeof input.mode === 'string' && MODES.has(input.mode) ? input.mode : '';
  const out = {
    at: validTime(input.at) ? Math.floor(input.at) : Date.now(),
    state,
    reasonCode: cleanCode(input.reasonCode, 80),
    mode,
    targetLabel: clean(input.targetLabel || '', 120),
    failureCount: Number.isFinite(input.failureCount) && input.failureCount > 0 ? Math.min(Math.floor(input.failureCount), 100000) : 0,
    lastSuccessAt: validTime(input.lastSuccessAt) ? Math.floor(input.lastSuccessAt) : null,
    lastError: clean(input.lastError || '', 200),
    components: sanitizeComponents(input.components),
    driftKinds: sanitizeDriftKinds(input.driftKinds),
  };
  return out;
}

function validEntry(entry) {
  return !!(entry && typeof entry === 'object'
    && validTime(entry.at)
    && typeof entry.state === 'string' && STATES.has(entry.state));
}

function read(options) {
  const file = historyFile(options);
  try {
    if (!file) return { version: VERSION, entries: [] };
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return { version: VERSION, entries: [] };
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || parsed.version !== VERSION || !Array.isArray(parsed.entries)) {
      return { version: VERSION, entries: [] };
    }
    const entries = parsed.entries.filter(validEntry).map(sanitizeEntry).slice(0, MAX_ENTRIES);
    return { version: VERSION, entries };
  } catch {
    return { version: VERSION, entries: [] };
  }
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

const SIGNATURE_FIELDS = ['state', 'reasonCode', 'mode', 'targetLabel', 'failureCount', 'lastSuccessAt', 'lastError'];

function signature(entry) {
  const parts = [];
  for (const field of SIGNATURE_FIELDS) parts.push(String(entry[field] == null ? '' : entry[field]));
  parts.push(COMPONENTS.map((key) => entry.components[key] || '').join(','));
  parts.push((entry.driftKinds || []).join(','));
  return parts.join('|');
}

function sameEntry(a, b) {
  if (!a || !b) return false;
  return signature(a) === signature(b);
}

function summary(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const latest = list[0] || null;
  let blockedCount = 0;
  let degradedCount = 0;
  let unhealthyCount = 0;
  for (const entry of list) {
    if (!entry) continue;
    if (entry.state === 'blocked') blockedCount += 1;
    if (entry.state === 'degraded') degradedCount += 1;
    if (entry.state !== 'healthy') unhealthyCount += 1;
  }
  return {
    count: list.length,
    lastChangeAt: latest ? latest.at : null,
    lastState: latest ? latest.state : null,
    lastReasonCode: latest ? latest.reasonCode : '',
    lastFailureCount: latest ? latest.failureCount : 0,
    blockedCount,
    degradedCount,
    unhealthyCount,
  };
}

function recordHealth(entry, options) {
  const safe = sanitizeEntry(entry);
  const history = read(options);
  const latest = history.entries[0] || null;
  if (latest && sameEntry(latest, safe)) {
    return { ok: true, recorded: false, entry: latest, entries: history.entries.slice(), summary: summary(history.entries) };
  }
  history.entries.unshift(safe);
  history.entries = history.entries.slice(0, MAX_ENTRIES);
  const persisted = write(history, options);
  return {
    ok: true,
    recorded: true,
    persisted,
    entry: safe,
    entries: history.entries.slice(),
    summary: summary(history.entries),
  };
}

function list(options) {
  return read(options).entries.slice();
}

function clear(options) {
  write({ version: VERSION, entries: [] }, options);
  return { ok: true, entries: [], summary: summary([]) };
}

module.exports = {
  VERSION,
  MAX_ENTRIES,
  MAX_FILE_BYTES,
  COMPONENTS,
  historyFile,
  sanitizeEntry,
  summary,
  read,
  recordHealth,
  list,
  clear,
};
