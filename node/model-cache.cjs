'use strict';

/**
 * Persistent model discovery cache.
 *
 * Records are stored on disk (plugin data directory) so a restarted worker can
 * serve the last successful model catalog immediately. Local/SSH ACP discovery
 * and HTTP API discovery use separate cache records and refresh policies:
 *   - local / ssh (ACP): fresh for 30 minutes, failure retry after 60 seconds
 *   - http: fresh for 5 minutes, failure retry after 30 seconds
 *
 * Nothing credentialed is ever written here: HTTP cache keys use baseUrl only
 * (never the token), and cached models are reduced to id/name/description/group/efforts.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const paths = require('./paths.cjs');
const { redactSensitiveText } = require('./diagnostics-report.cjs');

const CACHE_VERSION = 1;
const MAX_RECORDS = 32;
const MAX_MODELS = 200;

const POLICIES = Object.freeze({
  local: Object.freeze({ kind: 'acp', freshTtlMs: 30 * 60 * 1000, failureRetryMs: 60 * 1000 }),
  ssh: Object.freeze({ kind: 'acp', freshTtlMs: 30 * 60 * 1000, failureRetryMs: 60 * 1000 }),
  http: Object.freeze({ kind: 'http', freshTtlMs: 5 * 60 * 1000, failureRetryMs: 30 * 1000 }),
});

function sourceOf(cfg) {
  const mode = cfg && cfg.mode;
  if (mode === 'ssh') return 'ssh';
  if (mode === 'http') return 'http';
  return 'local';
}

function policyFor(cfg) {
  return POLICIES[sourceOf(cfg)];
}

/** Non-secret cache identity. HTTP never includes the token. */
function identityOf(cfg) {
  const source = sourceOf(cfg);
  const c = cfg || {};
  if (source === 'http') return ['http', String(c.baseUrl || '')].join('\n');
  if (source === 'ssh') {
    return [
      'ssh',
      String(c.profile || 'default'),
      String(c.sshProfile || 'default'),
      String(c.sshHost || ''),
      String(c.sshPort || ''),
      String(c.sshCwd || ''),
      String(c.sshIdentityFile || ''),
      String(c.sshProxyJump || ''),
      String(c.sshHermesPath || ''),
      String(c.sshExtraArgs || ''),
    ].join('\n');
  }
  return ['local', String(c.profile || 'default'), String(c.hermesPath || '')].join('\n');
}

function keyFor(cfg) {
  return crypto.createHash('sha256').update(identityOf(cfg)).digest('hex').slice(0, 32);
}

function descriptorFor(cfg) {
  const source = sourceOf(cfg);
  const c = cfg || {};
  const out = { source, kind: POLICIES[source].kind };
  if (source === 'http') out.baseUrl = String(c.baseUrl || '');
  else if (source === 'ssh') out.profile = String(c.sshProfile || 'default');
  else out.profile = String(c.profile || 'default');
  return out;
}

function cacheFile(options) {
  if (options && options.modelCacheFile) return options.modelCacheFile;
  return paths.modelCacheFilePath(options || {});
}

function nowOf(options) {
  return options && typeof options.now === 'number' && Number.isFinite(options.now) ? options.now : Date.now();
}

function emptyCache() {
  return { version: CACHE_VERSION, records: {} };
}

function cleanModels(models) {
  const out = [];
  const seen = new Set();
  if (!Array.isArray(models)) return out;
  for (const item of models) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const entry = { id, name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id };
    if (typeof item.description === 'string' && item.description.trim()) entry.description = item.description.trim();
    if (typeof item.group === 'string' && item.group.trim()) entry.group = item.group.trim();
    if (Array.isArray(item.efforts)) {
      const efforts = item.efforts.filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim());
      if (efforts.length) entry.efforts = efforts.slice(0, 20);
    }
    out.push(entry);
    if (out.length >= MAX_MODELS) break;
  }
  return out;
}

function validTime(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function validRecord(record) {
  if (!record || typeof record !== 'object') return false;
  if (record.source !== 'local' && record.source !== 'ssh' && record.source !== 'http') return false;
  if (record.kind !== 'acp' && record.kind !== 'http') return false;
  if (!Array.isArray(record.models)) return false;
  return record.models.every((m) => m && typeof m.id === 'string' && typeof m.name === 'string');
}

function readCache(options) {
  const file = cacheFile(options);
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return emptyCache();
  }
  if (!parsed || typeof parsed !== 'object' || parsed.version !== CACHE_VERSION || !parsed.records || typeof parsed.records !== 'object' || Array.isArray(parsed.records)) {
    return emptyCache();
  }
  const records = {};
  for (const [key, record] of Object.entries(parsed.records)) {
    if (!/^[a-f0-9]{16,64}$/.test(key) || !validRecord(record)) continue;
    records[key] = record;
  }
  return { version: CACHE_VERSION, records };
}

function writeCache(cache, options) {
  const file = cacheFile(options);
  const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const records = Object.entries((cache && cache.records) || {})
      .sort((a, b) => (Number(b[1].lastAttemptAt) || 0) - (Number(a[1].lastAttemptAt) || 0))
      .slice(0, MAX_RECORDS);
    const payload = { version: CACHE_VERSION, records: Object.fromEntries(records) };
    fs.writeFileSync(tmp, JSON.stringify(payload) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
    return true;
  } catch {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    return false;
  }
}

function getEntry(cfg, options) {
  const cache = readCache(options);
  const record = cache.records[keyFor(cfg)];
  if (!record || record.source !== sourceOf(cfg)) return null;
  return Object.assign({}, record, { models: cleanModels(record.models) });
}

function recordSuccess(cfg, models, options) {
  const clean = cleanModels(models);
  if (!clean.length) return null;
  const now = nowOf(options);
  const policy = policyFor(cfg);
  const cache = readCache(options);
  const key = keyFor(cfg);
  const entry = Object.assign(descriptorFor(cfg), {
    policy: { freshTtlMs: policy.freshTtlMs, failureRetryMs: policy.failureRetryMs },
    models: clean,
    updatedAt: now,
    lastSuccessAt: now,
    lastAttemptAt: now,
    lastError: null,
  });
  cache.records[key] = entry;
  writeCache(cache, options);
  return entry;
}

function recordFailure(cfg, error, options) {
  const now = nowOf(options);
  const cache = readCache(options);
  const key = keyFor(cfg);
  const existing = cache.records[key];
  const base = existing && existing.source === sourceOf(cfg)
    ? Object.assign({}, existing, { models: cleanModels(existing.models) })
    : Object.assign(descriptorFor(cfg), { models: [], updatedAt: null, lastSuccessAt: null, lastAttemptAt: null, lastError: null });
  const policy = policyFor(cfg);
  base.policy = { freshTtlMs: policy.freshTtlMs, failureRetryMs: policy.failureRetryMs };
  base.lastAttemptAt = now;
  base.lastError = redactSensitiveText(String(error == null ? 'model-discovery-failed' : error)).trim().slice(0, 200) || 'model-discovery-failed';
  cache.records[key] = base;
  writeCache(cache, options);
  return base;
}

function isFresh(entry, policy, now) {
  const at = typeof now === 'number' ? now : Date.now();
  const p = policy || POLICIES.local;
  return !!(entry && Array.isArray(entry.models) && entry.models.length
    && !entry.lastError && validTime(entry.updatedAt) && at - entry.updatedAt < p.freshTtlMs);
}

function shouldThrottleFailure(entry, policy, now) {
  const at = typeof now === 'number' ? now : Date.now();
  const p = policy || POLICIES.local;
  return !!(entry && entry.lastError && validTime(entry.lastAttemptAt) && at - entry.lastAttemptAt < p.failureRetryMs);
}

function statusFor(cfg, options) {
  const source = sourceOf(cfg);
  const policy = policyFor(cfg);
  const now = nowOf(options);
  const entry = getEntry(cfg, options);
  const models = entry ? entry.models : [];
  const hasCache = models.length > 0;
  const updatedAt = entry && validTime(entry.updatedAt) ? entry.updatedAt : null;
  const lastSuccessAt = entry && validTime(entry.lastSuccessAt) ? entry.lastSuccessAt : null;
  const lastAttemptAt = entry && validTime(entry.lastAttemptAt) ? entry.lastAttemptAt : null;
  const lastError = entry && typeof entry.lastError === 'string' && entry.lastError ? entry.lastError : null;
  let fresh = false;
  let stale = false;
  let nextRefreshAt = null;
  if (hasCache) {
    fresh = isFresh(entry, policy, now);
    stale = !fresh;
    if (fresh) {
      nextRefreshAt = updatedAt + policy.freshTtlMs;
    } else {
      nextRefreshAt = (lastError && lastAttemptAt)
        ? Math.max(now, lastAttemptAt + policy.failureRetryMs)
        : now;
    }
  } else if (lastError && lastAttemptAt) {
    nextRefreshAt = Math.max(now, lastAttemptAt + policy.failureRetryMs);
  }
  return {
    source,
    kind: policy.kind,
    hasCache,
    hit: !!entry,
    modelCount: models.length,
    fresh,
    stale,
    updatedAt,
    lastSuccessAt,
    lastAttemptAt,
    lastError,
    ttlMs: policy.freshTtlMs,
    failureRetryMs: policy.failureRetryMs,
    nextRefreshAt,
  };
}

module.exports = {
  CACHE_VERSION,
  POLICIES,
  sourceOf,
  policyFor,
  identityOf,
  keyFor,
  cleanModels,
  readCache,
  writeCache,
  getEntry,
  recordSuccess,
  recordFailure,
  isFresh,
  shouldThrottleFailure,
  statusFor,
  cacheFile,
};
