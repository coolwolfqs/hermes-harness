'use strict';

/**
 * Redacted, size-bounded support bundle builder for cross-device troubleshooting.
 *
 * Includes platform metadata, non-secret whitelisted config, health summary,
 * health/sync/diagnostics histories and the latest redacted diagnostics report.
 * Never reads .env files, vaults, provider auth files or raw profile configs.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const configTransfer = require('./config-transfer.cjs');
const healthHistory = require('./health-history.cjs');
const syncHistory = require('./sync-history.cjs');
const diagnosticsHistory = require('./diagnostics-history.cjs');
const { redactSensitiveText } = require('./diagnostics-report.cjs');

const SCHEMA_VERSION = 1;
const GENERATOR = 'hermes-harness';
const MAX_BYTES = 256 * 1024;
const MAX_REPORT_BYTES = 32 * 1024;
const SECRET_KEY_RE = /^(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|private[_-]?key|token|secret|password|passwd|authorization)$/i;

function pad2(value) {
  return String(value).padStart(2, '0');
}

function supportBundleFilename(date) {
  const d = date instanceof Date ? date : new Date();
  return 'hermes-harness-support-' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate())
    + '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds()) + '.json';
}

function readPluginVersion(options) {
  if (options && typeof options.pluginVersion === 'string' && options.pluginVersion.trim()) {
    return options.pluginVersion.trim().slice(0, 32);
  }
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'ghost.json'), 'utf8'));
    if (manifest && typeof manifest.version === 'string') return manifest.version.trim().slice(0, 32);
  } catch { /* ignore */ }
  return '';
}

function redactDeep(value, depth) {
  const level = depth || 0;
  if (level > 12) return '';
  if (typeof value === 'string') return redactSensitiveText(value);
  if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, level + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) {
      if (SECRET_KEY_RE.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactDeep(value[key], level + 1);
      }
    }
    return out;
  }
  return '';
}

function truncateUtf8(text, maxBytes) {
  const str = typeof text === 'string' ? text : '';
  if (Buffer.byteLength(str, 'utf8') <= maxBytes) return { text: str, truncated: false };
  if (maxBytes <= 0) return { text: '', truncated: true };
  let lo = 0;
  let hi = str.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (Buffer.byteLength(str.slice(0, mid), 'utf8') <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  return { text: str.slice(0, lo), truncated: true };
}

function safeReadHealthEntries(options) {
  if (options && Array.isArray(options.healthEntries)) {
    return options.healthEntries.slice(0, healthHistory.MAX_ENTRIES).map(healthHistory.sanitizeEntry);
  }
  try {
    return healthHistory.list(options && options.healthHistoryOptions);
  } catch {
    return [];
  }
}

function safeReadSyncEntries(options) {
  if (options && Array.isArray(options.syncEntries)) {
    return options.syncEntries.slice(0, syncHistory.MAX_ENTRIES).map((e) => syncHistory.sanitizeEntry(e));
  }
  try {
    return syncHistory.listHistory(options && options.syncHistoryOptions);
  } catch {
    return [];
  }
}

function safeReadDiagnosticsEntries(options) {
  if (options && Array.isArray(options.diagnosticsEntries)) {
    return options.diagnosticsEntries.slice(0, diagnosticsHistory.MAX_ENTRIES).map(diagnosticsHistory.sanitize);
  }
  try {
    return diagnosticsHistory.list(options && options.diagnosticsHistoryOptions);
  } catch {
    return [];
  }
}

function summarizeSyncHistory(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const latest = list[0] || null;
  let okCount = 0;
  let failCount = 0;
  let changedCount = 0;
  let repeatedTotal = 0;
  for (const entry of list) {
    if (!entry) continue;
    if (entry.ok === true) okCount += 1;
    else failCount += 1;
    if (entry.changed === true) changedCount += 1;
    repeatedTotal += Number.isFinite(entry.repeatCount) && entry.repeatCount >= 1 ? Math.floor(entry.repeatCount) : 1;
  }
  return {
    count: list.length,
    repeatedTotal,
    okCount,
    failCount,
    changedCount,
    lastAt: latest ? latest.at : null,
    lastOk: latest ? latest.ok === true : null,
    lastError: latest && !latest.ok ? (latest.error || '') : '',
    lastProviderId: latest ? (latest.providerId || '') : '',
  };
}

function summarizeDiagnosticsHistory(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const latest = list[0] || null;
  let okCount = 0;
  let failCount = 0;
  for (const entry of list) {
    if (!entry) continue;
    if (entry.ok === true) okCount += 1;
    else failCount += 1;
  }
  return {
    count: list.length,
    okCount,
    failCount,
    lastAt: latest ? latest.at : null,
    lastOk: latest ? latest.ok === true : null,
    lastError: latest && !latest.ok ? (latest.error || '') : '',
  };
}

function summarizeHealthInput(health, healthEntries) {
  if (health && typeof health === 'object') {
    const out = {
      state: typeof health.state === 'string' ? health.state : 'unknown',
      reasonCode: typeof health.reasonCode === 'string' ? health.reasonCode : '',
      mode: typeof health.mode === 'string' ? health.mode : '',
      hostLabel: typeof health.hostLabel === 'string' ? health.hostLabel : '',
      targetLabel: typeof health.targetLabel === 'string' ? health.targetLabel : '',
      failureCount: Number.isInteger(health.failureCount) ? health.failureCount : 0,
      lastAttemptAt: typeof health.lastAttemptAt === 'number' ? health.lastAttemptAt : null,
      lastSuccessAt: typeof health.lastSuccessAt === 'number' ? health.lastSuccessAt : null,
      nextRefreshAt: typeof health.nextRefreshAt === 'number' ? health.nextRefreshAt : null,
      nextRetryAt: typeof health.nextRetryAt === 'number' ? health.nextRetryAt : null,
      lastError: typeof health.lastError === 'string' ? health.lastError : null,
      actions: Array.isArray(health.actions) ? health.actions.filter((a) => typeof a === 'string').slice(0, 12) : [],
    };
    if (health.components && typeof health.components === 'object') {
      const comps = {};
      for (const key of healthHistory.COMPONENTS) {
        const c = health.components[key];
        if (c && typeof c === 'object' && typeof c.state === 'string') comps[key] = { state: c.state };
      }
      out.components = comps;
    }
    return redactDeep(out);
  }
  const latest = Array.isArray(healthEntries) && healthEntries.length ? healthEntries[0] : null;
  if (!latest) return null;
  return {
    state: latest.state,
    reasonCode: latest.reasonCode || '',
    mode: latest.mode || '',
    targetLabel: latest.targetLabel || '',
    failureCount: latest.failureCount || 0,
    lastSuccessAt: latest.lastSuccessAt || null,
    lastError: latest.lastError || null,
    components: latest.components || {},
  };
}

function serialize(payload) {
  return JSON.stringify(payload, null, 2) + '\n';
}

function markTruncated(payload, sections, name) {
  payload.truncated = true;
  if (!sections.includes(name)) sections.push(name);
  payload.truncatedSections = sections.slice();
}

function buildSupportBundle(options) {
  const opts = options || {};
  const now = opts.now instanceof Date ? opts.now : (typeof opts.now === 'number' ? new Date(opts.now) : new Date());
  const maxBytes = Number.isFinite(opts.maxBytes) && opts.maxBytes > 1024 ? Math.floor(opts.maxBytes) : MAX_BYTES;
  const maxReportBytes = Number.isFinite(opts.maxReportBytes) && opts.maxReportBytes >= 0 ? Math.floor(opts.maxReportBytes) : MAX_REPORT_BYTES;

  const healthEntries = safeReadHealthEntries(opts);
  const syncEntries = safeReadSyncEntries(opts);
  const diagEntries = safeReadDiagnosticsEntries(opts);

  const rawReport = typeof opts.latestDiagnosticReport === 'string'
    ? opts.latestDiagnosticReport
    : (diagEntries[0] && typeof diagEntries[0].report === 'string' ? diagEntries[0].report : '');
  const redactedReport = redactSensitiveText(rawReport);
  const cappedReport = truncateUtf8(redactedReport, maxReportBytes);

  const platformInfo = opts.platform && typeof opts.platform === 'object'
    ? {
      platform: String(opts.platform.platform || os.platform()),
      release: String(opts.platform.release || os.release()),
      arch: String(opts.platform.arch || os.arch()),
      node: String(opts.platform.node || process.version),
    }
    : {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      node: process.version,
    };

  const payload = {
    schemaVersion: SCHEMA_VERSION,
    generator: GENERATOR,
    generatedAt: now.toISOString(),
    pluginVersion: readPluginVersion(opts),
    platform: redactDeep(platformInfo),
    config: redactDeep(configTransfer.sanitizeConfigForExport(opts.config)),
    health: summarizeHealthInput(opts.health, healthEntries),
    healthHistory: {
      summary: healthHistory.summary(healthEntries),
      entries: redactDeep(healthEntries),
    },
    syncHistory: {
      summary: summarizeSyncHistory(syncEntries),
      entries: redactDeep(syncEntries),
    },
    diagnosticsHistory: {
      summary: summarizeDiagnosticsHistory(diagEntries),
      entries: redactDeep(diagEntries),
    },
    latestDiagnosticReport: cappedReport.text,
    truncated: false,
  };

  const truncatedSections = [];
  if (cappedReport.truncated) markTruncated(payload, truncatedSections, 'latestDiagnosticReport');

  let text = serialize(payload);
  while (Buffer.byteLength(text, 'utf8') > maxBytes && payload.latestDiagnosticReport.length > 0) {
    const nextLen = Math.floor(payload.latestDiagnosticReport.length / 2);
    payload.latestDiagnosticReport = nextLen > 16 ? payload.latestDiagnosticReport.slice(0, nextLen) : '';
    markTruncated(payload, truncatedSections, 'latestDiagnosticReport');
    text = serialize(payload);
  }
  while (Buffer.byteLength(text, 'utf8') > maxBytes && payload.diagnosticsHistory.entries.length > 0) {
    payload.diagnosticsHistory.entries.pop();
    markTruncated(payload, truncatedSections, 'diagnosticsHistory');
    text = serialize(payload);
  }
  while (Buffer.byteLength(text, 'utf8') > maxBytes && payload.syncHistory.entries.length > 0) {
    payload.syncHistory.entries.pop();
    markTruncated(payload, truncatedSections, 'syncHistory');
    text = serialize(payload);
  }
  while (Buffer.byteLength(text, 'utf8') > maxBytes && payload.healthHistory.entries.length > 0) {
    payload.healthHistory.entries.pop();
    markTruncated(payload, truncatedSections, 'healthHistory');
    text = serialize(payload);
  }

  return {
    ok: true,
    schemaVersion: SCHEMA_VERSION,
    generatedAt: payload.generatedAt,
    filename: supportBundleFilename(now),
    truncated: payload.truncated === true,
    truncatedSections: payload.truncatedSections || [],
    bytes: Buffer.byteLength(text, 'utf8'),
    bundle: payload,
    text,
  };
}

module.exports = {
  SCHEMA_VERSION,
  GENERATOR,
  MAX_BYTES,
  MAX_REPORT_BYTES,
  supportBundleFilename,
  redactDeep,
  summarizeSyncHistory,
  summarizeDiagnosticsHistory,
  buildSupportBundle,
};
