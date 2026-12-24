'use strict';

/**
 * Persistent, non-secret cache for Hermes connection status probes.
 *
 * Status checks can be expensive on Windows (fresh Python CLI startup) and can
 * block for a long time while Hermes is updating. This cache stores only the
 * redacted status payload under a config-fingerprint key; credentials are
 * never written to disk (HTTP tokens contribute only a one-way digest).
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeFileAtomicSync } = require('./fs-atomic.cjs');
const { redactSensitiveText } = require('./diagnostics-report.cjs');

const CACHE_VERSION = 1;
const MAX_RECORDS = 32;
const TTL = Object.freeze({
  successMs: 5 * 60 * 1000,
  failureMs: 30 * 1000,
  updateLockMs: 15 * 1000,
});

function sha256(text, len) {
  return crypto.createHash('sha256').update(String(text || '')).digest('hex').slice(0, len || 32);
}

function tokenDigest(token) {
  const value = typeof token === 'string' ? token : '';
  return value ? sha256(value, 16) : '';
}

function keyFor(cfg, authDigest) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const parts = [
    'v1',
    String(c.mode || 'local'),
    String(c.profile || ''),
    String(c.hermesPath || ''),
    String(c.sshHost || ''),
    String(c.sshPort || ''),
    String(c.sshProfile || ''),
    String(c.sshCwd || ''),
    String(c.sshIdentityFile || ''),
    String(c.sshProxyJump || ''),
    String(c.sshHermesPath || ''),
    String(c.sshExtraArgs || ''),
    String(c.baseUrl || ''),
    c.allowInsecureHttp === true ? '1' : '0',
    String(authDigest || ''),
  ];
  return sha256(parts.join('\n'), 32);
}

function validTime(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function shortRedacted(value, max) {
  const text = redactSensitiveText(String(value == null ? '' : value)).trim();
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

function sanitizeTimings(input) {
  if (!input || typeof input !== 'object') return null;
  const out = {};
  for (const key of ['versionMs', 'acpCheckMs', 'httpMs', 'sshMs', 'totalMs']) {
    const value = input[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) out[key] = Math.round(value);
  }
  return Object.keys(out).length ? out : null;
}

function sanitizeResult(result) {
  const src = result && typeof result === 'object' ? result : {};
  const out = {};
  if (typeof src.ok === 'boolean') out.ok = src.ok;
  if (typeof src.mode === 'string') out.mode = shortRedacted(src.mode, 16);
  if (typeof src.target === 'string') out.target = shortRedacted(src.target, 300);
  if (typeof src.output === 'string') out.output = shortRedacted(src.output, 500);
  if (typeof src.error === 'string') out.error = shortRedacted(src.error, 300);
  if (typeof src.errorCode === 'string' && /^[a-z][a-zA-Z0-9-]{1,63}$/.test(src.errorCode)) out.errorCode = src.errorCode;
  if (src.retryable === true) out.retryable = true;
  if (typeof src.version === 'string') out.version = shortRedacted(src.version, 120);
  if (src.updateLock && typeof src.updateLock === 'object') {
    const lock = { active: src.updateLock.active === true };
    if (typeof src.updateLock.pid === 'number' && Number.isInteger(src.updateLock.pid) && src.updateLock.pid > 0) lock.pid = src.updateLock.pid;
    if (typeof src.updateLock.source === 'string') lock.source = shortRedacted(src.updateLock.source, 32);
    out.updateLock = lock;
  }
  const timings = sanitizeTimings(src.timings);
  if (timings) out.timings = timings;
  return out;
}

function ttlFor(result) {
  if (!result || result.ok !== true) {
    return result && result.errorCode === 'hermes-update-in-progress' ? TTL.updateLockMs : TTL.failureMs;
  }
  return TTL.successMs;
}

function emptyCache() {
  return { version: CACHE_VERSION, records: {} };
}

function readCache(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || parsed.version !== CACHE_VERSION
      || !parsed.records || typeof parsed.records !== 'object' || Array.isArray(parsed.records)) {
      return emptyCache();
    }
    const records = {};
    for (const [key, record] of Object.entries(parsed.records)) {
      if (!/^[a-f0-9]{32}$/.test(key) || !record || typeof record !== 'object') continue;
      if (!validTime(record.storedAt) || !record.result || typeof record.result !== 'object') continue;
      const result = sanitizeResult(record.result);
      if (typeof result.ok !== 'boolean') continue;
      records[key] = { storedAt: record.storedAt, result };
    }
    return { version: CACHE_VERSION, records };
  } catch {
    return emptyCache();
  }
}

function writeCache(cache, file) {
  try {
    const entries = Object.entries(cache.records || {})
      .sort((a, b) => (Number(b[1].storedAt) || 0) - (Number(a[1].storedAt) || 0))
      .slice(0, MAX_RECORDS);
    const payload = { version: CACHE_VERSION, records: Object.fromEntries(entries) };
    writeFileAtomicSync(file, JSON.stringify(payload) + '\n', { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

function get(key, options) {
  const opts = options || {};
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const record = readCache(opts.file).records[key] || null;
  if (!record) return { record: null, fresh: false, ttlMs: 0, ageMs: 0, expiresAt: 0 };
  const ttlMs = ttlFor(record.result);
  const ageMs = Math.max(0, now - record.storedAt);
  return {
    record,
    fresh: ageMs < ttlMs,
    ttlMs,
    ageMs,
    expiresAt: record.storedAt + ttlMs,
  };
}

function set(key, result, options) {
  const opts = options || {};
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const file = opts.file;
  const entry = { storedAt: now, result: sanitizeResult(result) };
  const cache = readCache(file);
  cache.records[key] = entry;
  writeCache(cache, file);
  return { record: entry, ttlMs: ttlFor(entry.result), expiresAt: now + ttlFor(entry.result) };
}

module.exports = {
  CACHE_VERSION,
  MAX_RECORDS,
  TTL,
  tokenDigest,
  keyFor,
  sanitizeResult,
  ttlFor,
  readCache,
  get,
  set,
};
