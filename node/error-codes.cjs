'use strict';

/**
 * Stable, UI-mappable error codes shared by the worker and tests.
 * Raw exception messages are kept in a separate redacted message field.
 */

const { redactSensitiveText } = require('./diagnostics-report.cjs');

const CODES = Object.freeze([
  'invalid-config', 'invalid-mode', 'invalid-profile', 'invalid-hermesPath',
  'invalid-cindyProviderId', 'invalid-syncScope', 'invalid-sshProfile',
  'invalid-sshHost', 'invalid-sshCwd', 'invalid-sshPort', 'invalid-sshIdentityFile',
  'invalid-sshProxyJump', 'invalid-sshHermesPath', 'invalid-sshExtraArgs',
  'invalid-baseUrl', 'insecure-http-unconfirmed', 'missing-base-url', 'missing-token',
  'hermes-path-not-executable', 'hermes-path-not-runnable', 'hermes-not-found',
  'profile-config-not-found', 'ssh-profile-not-found', 'remote-home-unavailable',
  'health-check-failed', 'capabilities-check-failed', 'models-check-failed', 'acp-check-failed',
  'worker-failed', 'sync-failed', 'sync-preview-failed', 'config-not-found',
  'config-too-large', 'config-busy', 'config-write-failed', 'backup-failed',
  'invalid-backup', 'backup-not-found', 'cindy-db-not-found', 'cindy-schema-unsupported',
  'cindy-provider-read-failed', 'provider-base-url-invalid', 'provider-not-found',
  'invalid-provider', 'sqlite-unavailable', 'no-models-discovered', 'model-discovery-failed',
  'invalid-model-options', 'probe-failed', 'diagnostics-failed', 'invalid-request', 'timeout',
  'unavailable', 'empty-result',
]);

const KNOWN = new Set(CODES);
const ALIASES = Object.freeze({
  'invalid-base-url': 'invalid-baseUrl',
  'sync-preview-failed': 'sync-preview-failed',
  'config-read-failed': 'config-not-found',
  'model-options-failed': 'model-discovery-failed',
  'models-discovery-failed': 'model-discovery-failed',
  'cindy-provider-not-found': 'provider-not-found',
  'invalid-provider-id': 'invalid-provider',
  'missing-api-token': 'missing-token',
});

function normalizeErrorCode(value, fallback) {
  const code = typeof value === 'string' ? value.trim() : '';
  if (KNOWN.has(code)) return code;
  if (ALIASES[code]) return ALIASES[code];
  const fb = typeof fallback === 'string' && KNOWN.has(fallback) ? fallback : 'worker-failed';
  return fb;
}

function safeErrorMessage(error, max) {
  const text = error && typeof error === 'object' && typeof error.message === 'string'
    ? error.message : (error == null ? '' : String(error));
  return redactSensitiveText(text).trim().slice(0, typeof max === 'number' && max > 0 ? max : 200);
}

function errorResult(code, error, extra, fallback) {
  const normalized = normalizeErrorCode(code, fallback || 'worker-failed');
  const out = { ok: false, error: normalized };
  const message = safeErrorMessage(error);
  if (message) out.message = message;
  if (extra && typeof extra === 'object') Object.assign(out, extra);
  return out;
}

module.exports = { CODES, KNOWN, ALIASES, normalizeErrorCode, safeErrorMessage, errorResult };
