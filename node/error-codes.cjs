'use strict';

/**
 * Stable, UI-mappable error codes shared by the worker and tests.
 * Raw exception messages are kept in a separate redacted message field.
 */

const crypto = require('node:crypto');
const { redactSensitiveText } = require('./diagnostics-report.cjs');

const CODES = Object.freeze([
  'invalid-config', 'invalid-mode', 'invalid-profile', 'invalid-hermesPath',
  'invalid-cindyProviderId', 'invalid-syncScope', 'invalid-sshProfile',
  'invalid-sshHost', 'invalid-sshCwd', 'invalid-sshPort', 'invalid-sshIdentityFile',
  'invalid-sshProxyJump', 'invalid-sshHermesPath', 'invalid-sshExtraArgs',
  'invalid-baseUrl', 'insecure-http-unconfirmed', 'missing-base-url', 'missing-token',
  'hermes-path-not-executable', 'hermes-path-not-runnable', 'hermes-not-found',
  'profile-config-not-found', 'ssh-profile-not-found', 'remote-home-unavailable',
  'hermes-update-in-progress',
  'health-check-failed', 'capabilities-check-failed', 'models-check-failed', 'acp-check-failed',
  'worker-failed', 'sync-failed', 'sync-preview-failed', 'config-not-found',
  'config-too-large', 'config-busy', 'config-write-failed', 'backup-failed',
  'config-file-too-large', 'invalid-config-file', 'unsupported-config-version',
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

const ACP_RPC_MAP = Object.freeze({
  '-32700': 'invalid-request',
  '-32600': 'invalid-request',
  '-32601': 'unavailable',
  '-32602': 'invalid-request',
  '-32603': 'worker-failed',
});

const RETRYABLE_CODES = new Set([
  'timeout',
  'hermes-update-in-progress',
  'unavailable',
  'config-busy',
  'health-check-failed',
  'capabilities-check-failed',
  'models-check-failed',
  'model-discovery-failed',
  'probe-failed',
]);

const SUGGESTION_MAP = Object.freeze({
  'invalid-profile': 'fix-config',
  'invalid-config': 'fix-config',
  'invalid-mode': 'fix-config',
  'invalid-syncScope': 'fix-config',
  'invalid-baseUrl': 'http-url',
  'missing-base-url': 'http-url',
  'insecure-http-unconfirmed': 'http-https',
  'missing-token': 'http-token',
  'invalid-sshHost': 'ssh-target',
  'invalid-sshPort': 'ssh-target',
  'invalid-sshIdentityFile': 'ssh-target',
  'invalid-sshProxyJump': 'ssh-target',
  'invalid-sshExtraArgs': 'ssh-target',
  'invalid-sshHermesPath': 'ssh-hermes-path',
  'remote-home-unavailable': 'ssh-home',
  'hermes-not-found': 'hermes-missing',
  'hermes-path-not-executable': 'hermes-missing',
  'hermes-path-not-runnable': 'hermes-missing',
  'acp-check-failed': 'acp-check',
  'profile-config-not-found': 'profile-missing',
  'ssh-profile-not-found': 'profile-missing',
  'config-not-found': 'config-fix',
  'config-file-too-large': 'config-import-fix',
  'invalid-config-file': 'config-import-fix',
  'unsupported-config-version': 'config-import-fix',
  'config-busy': 'config-fix',
  'config-write-failed': 'config-fix',
  'backup-failed': 'config-fix',
  'provider-not-found': 'cindy-provider',
  'cindy-db-not-found': 'cindy-provider',
  'cindy-schema-unsupported': 'cindy-provider',
  'cindy-provider-read-failed': 'cindy-provider',
  'provider-base-url-invalid': 'cindy-provider',
  'no-models-discovered': 'model-discovery',
  'model-discovery-failed': 'model-discovery',
  'timeout': 'http-reachability',
  'hermes-update-in-progress': 'hermes-update',
  'unavailable': 'http-reachability',
});

function createOperationId(prefix) {
  const cleanPrefix = typeof prefix === 'string' && /^[a-z][a-z0-9]{0,11}$/.test(prefix.trim())
    ? prefix.trim() : 'op';
  return cleanPrefix + '-' + crypto.randomBytes(6).toString('hex');
}

function mapSourceErrorCode(input, fallback) {
  if (typeof input === 'number' && Number.isFinite(input)) {
    const key = String(input);
    if (ACP_RPC_MAP[key]) return ACP_RPC_MAP[key];
    if (input === 401 || input === 403) return 'missing-token';
    if (input === 404) return 'unavailable';
    if (input === 408 || input === 504) return 'timeout';
    if (input === 429 || (input >= 500 && input <= 599)) return 'unavailable';
  }
  return normalizeErrorCode(input, fallback || 'worker-failed');
}

function toStructuredError(codeOrStatus, error, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const code = mapSourceErrorCode(codeOrStatus, opts.fallback || 'worker-failed');
  const message = safeErrorMessage(error);
  const suggestion = opts.suggestion || SUGGESTION_MAP[code] || 'generic-check';
  const retryable = typeof opts.retryable === 'boolean'
    ? opts.retryable
    : RETRYABLE_CODES.has(code);
  const out = { code, message, suggestion, retryable };
  if (typeof opts.operationId === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(opts.operationId)) {
    out.operationId = opts.operationId;
  }
  return out;
}

function errorResult(code, error, extra, fallback) {
  const normalized = normalizeErrorCode(code, fallback || 'worker-failed');
  const out = { ok: false, error: normalized };
  const message = safeErrorMessage(error);
  if (message) out.message = message;
  if (extra && typeof extra === 'object') Object.assign(out, extra);
  return out;
}

module.exports = {
  CODES,
  KNOWN,
  ALIASES,
  ACP_RPC_MAP,
  RETRYABLE_CODES,
  SUGGESTION_MAP,
  createOperationId,
  mapSourceErrorCode,
  toStructuredError,
  normalizeErrorCode,
  safeErrorMessage,
  errorResult,
};
