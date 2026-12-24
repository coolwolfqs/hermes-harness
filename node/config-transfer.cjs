'use strict';

/**
 * Safe, non-secret connection configuration export/import helpers.
 *
 * Export files contain only the non-secret connection fields. API tokens stay
 * in Cindy's vault, and plaintext HTTP confirmation is never imported as an
 * implicit approval: importing a plaintext HTTP config requires the user to
 * confirm the risk again in settings.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const config = require('./config.cjs');
const paths = require('./paths.cjs');

const SCHEMA_VERSION = 1;
const MAX_BYTES = 64 * 1024;
const GENERATOR = 'hermes-harness';
const TOP_KEYS = Object.freeze(['schemaVersion', 'exportedAt', 'generator', 'config']);
const CONFIG_KEYS = Object.freeze(Object.keys(config.DEFAULTS));
const DROPPABLE_PATH_FIELDS = Object.freeze(['hermesPath', 'sshIdentityFile']);

function pad2(value) {
  return String(value).padStart(2, '0');
}

function exportFilename(date) {
  const d = date instanceof Date ? date : new Date();
  return 'hermes-harness-config-' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate())
    + '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds()) + '.json';
}

function sanitizeConfigForExport(cfg) {
  const src = cfg && typeof cfg === 'object' ? cfg : {};
  const out = {};
  for (const key of CONFIG_KEYS) {
    if (key === 'allowInsecureHttp') {
      // Never carry a plaintext HTTP approval to another machine.
      out[key] = false;
    } else if (key in src && src[key] !== undefined && src[key] !== null) {
      out[key] = src[key];
    } else {
      out[key] = config.DEFAULTS[key];
    }
  }
  return out;
}

function exportConfig(cfg, options) {
  const opts = options || {};
  const now = opts.now instanceof Date ? opts.now : (typeof opts.now === 'number' ? new Date(opts.now) : new Date());
  const payload = {
    schemaVersion: SCHEMA_VERSION,
    exportedAt: now.toISOString(),
    generator: GENERATOR,
    config: sanitizeConfigForExport(cfg),
  };
  return {
    ok: true,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: payload.exportedAt,
    filename: exportFilename(now),
    text: JSON.stringify(payload, null, 2) + '\n',
  };
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validateImportedCandidate(raw, warnings) {
  let candidate = Object.assign({}, config.DEFAULTS);
  for (const key of CONFIG_KEYS) {
    if (key === 'allowInsecureHttp') {
      candidate[key] = false;
      continue;
    }
    if (key in raw) candidate[key] = raw[key];
  }
  const dropped = [];
  let checked = null;
  let insecure = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    checked = config.validateConfig(candidate);
    if (checked.ok) break;
    const error = checked.error || '';
    if (error === 'insecure-http-unconfirmed' && candidate.mode === 'http'
      && typeof candidate.baseUrl === 'string' && /^http:\/\//i.test(candidate.baseUrl.trim())) {
      const probe = config.validateConfig(Object.assign({}, candidate, { allowInsecureHttp: true }));
      if (probe.ok) {
        checked = probe;
        insecure = true;
        break;
      }
      return { ok: false, error: probe.error || 'invalid-config-file' };
    }
    const field = error === 'invalid-hermesPath' ? 'hermesPath'
      : (error === 'invalid-sshIdentityFile' ? 'sshIdentityFile' : '');
    if (!field || !DROPPABLE_PATH_FIELDS.includes(field) || candidate[field] === '') {
      return { ok: false, error: checked.error || 'invalid-config-file' };
    }
    // A path that is absolute on another OS (for example C:\\... imported on
    // macOS) is cleared with a warning; the target machine can auto-detect or
    // let the user choose its own path.
    candidate = Object.assign({}, candidate, { [field]: '' });
    dropped.push(field);
  }
  if (!checked || !checked.ok) return { ok: false, error: (checked && checked.error) || 'invalid-config-file' };
  const normalized = Object.assign({}, checked.config);
  const plainHttp = normalized.mode === 'http' && /^http:\/\//i.test(normalized.baseUrl || '');
  const needsInsecureConfirmation = plainHttp || insecure;
  normalized.allowInsecureHttp = false;
  if (dropped.includes('hermesPath')) warnings.push('hermes-path-cleared');
  if (dropped.includes('sshIdentityFile')) warnings.push('ssh-identity-cleared');
  return { ok: true, config: normalized, needsInsecureConfirmation };
}

function sameValue(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function previewImport(text, options) {
  const opts = options || {};
  if (typeof text !== 'string' || !text.trim()) return { ok: false, error: 'invalid-config-file' };
  if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) return { ok: false, error: 'config-file-too-large' };
  let parsed;
  try { parsed = JSON.parse(text); } catch { return { ok: false, error: 'invalid-config-file' }; }
  if (!isPlainObject(parsed)) return { ok: false, error: 'invalid-config-file' };
  for (const key of Object.keys(parsed)) {
    if (!TOP_KEYS.includes(key)) return { ok: false, error: 'invalid-config-file' };
  }
  if (parsed.schemaVersion === undefined) return { ok: false, error: 'invalid-config-file' };
  if (parsed.schemaVersion !== SCHEMA_VERSION) return { ok: false, error: 'unsupported-config-version' };
  if (!isPlainObject(parsed.config)) return { ok: false, error: 'invalid-config-file' };
  for (const key of Object.keys(parsed.config)) {
    if (!CONFIG_KEYS.includes(key)) return { ok: false, error: 'invalid-config-file' };
  }
  const warnings = [];
  const validated = validateImportedCandidate(parsed.config, warnings);
  if (!validated.ok) return { ok: false, error: validated.error };
  const next = validated.config;
  if (validated.needsInsecureConfirmation) warnings.push('insecure-http-confirmation-required');

  const pathOpts = Object.assign({}, opts.pathOptions || {});
  const home = opts.home || pathOpts.home || os.homedir();
  if (next.mode === 'local' && next.hermesPath && !config.isExecutable(next.hermesPath, opts.platform ? { platform: opts.platform } : undefined)) {
    warnings.push('hermes-path-unavailable');
  }
  if (next.sshIdentityFile) {
    const keyPath = next.sshIdentityFile.startsWith('~/') ? path.join(home, next.sshIdentityFile.slice(2)) : next.sshIdentityFile;
    if (!fs.existsSync(keyPath)) warnings.push('ssh-identity-unavailable');
  }
  if (next.mode === 'local' && next.profile) {
    try {
      const profileFile = paths.profileConfigPath(next.profile, Object.assign({ home }, pathOpts));
      if (!profileFile || !fs.existsSync(profileFile)) warnings.push('profile-config-missing');
    } catch { warnings.push('profile-config-missing'); }
  }

  const current = opts.currentConfig && typeof opts.currentConfig === 'object'
    ? opts.currentConfig : config.readConfig(opts.configOptions);
  const changed = [];
  for (const key of CONFIG_KEYS) {
    const from = current[key] === undefined ? config.DEFAULTS[key] : current[key];
    const to = next[key];
    if (!sameValue(from, to)) changed.push({ key, from, to });
  }
  const uniqueWarnings = warnings.filter((item, index) => warnings.indexOf(item) === index);
  return {
    ok: true,
    schemaVersion: SCHEMA_VERSION,
    config: next,
    changed,
    changedCount: changed.length,
    needsInsecureConfirmation: validated.needsInsecureConfirmation,
    warnings: uniqueWarnings,
  };
}

module.exports = {
  SCHEMA_VERSION,
  MAX_BYTES,
  TOP_KEYS,
  CONFIG_KEYS,
  exportFilename,
  sanitizeConfigForExport,
  exportConfig,
  previewImport,
};
