'use strict';

/**
 * Shared settings for the Hermes harness plugin.
 *
 * The settings are stored in a small JSON file so the ACP entry (a standalone Node
 * process started per task), the Node worker and the logic page all see the same
 * configuration. Nothing secret is stored here: Hermes keeps its own credentials
 * in its profile directory.
 */

const fs = require('node:fs');
const path = require('node:path');
const paths = require('./paths.cjs');
const ssh = require('./ssh.cjs');
const { writeFileAtomicSync } = require('./fs-atomic.cjs');

const DEFAULTS = Object.freeze({
  mode: 'local',
  profile: 'default',
  hermesPath: '',
  sshHost: '',
  sshCwd: '',
  sshPort: '',
  sshIdentityFile: '',
  sshProxyJump: '',
  sshHermesPath: '',
  sshExtraArgs: '',
  sshProfile: '',
  baseUrl: '',
  allowInsecureHttp: false,
  cindyProviderId: '',
  syncScope: 'url',
});

const PROFILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const HOST_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]*@(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:]+\])$/;
const CWD_RE = /^\/[A-Za-z0-9._\/-]*$/;
const MAX_PATH = 1024;

const settingsFilePath = paths.settingsFilePath;
const runtimeFilePath = paths.runtimeFilePath;

function normalizeBaseUrl(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password || u.search || u.hash) return null;
  let pathname = u.pathname.replace(/\/+$/, '');
  if (pathname === '/') pathname = '';
  if (pathname.split('/').some((seg) => seg === '..')) return null;
  return u.origin + pathname;
}

function isExecutable(file, options) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return false;
    const platform = options && options.platform ? options.platform : process.platform;
    if (platform === 'win32') return true;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function envDefaults(env) {
  const out = {};
  if (env.HERMES_MODE === 'ssh') out.mode = 'ssh';
  else if (env.HERMES_MODE === 'local') out.mode = 'local';
  if (typeof env.HERMES_PROFILE === 'string' && PROFILE_RE.test(env.HERMES_PROFILE.trim())) {
    out.profile = env.HERMES_PROFILE.trim();
  }
  if (typeof env.HERMES_ACP_HOST === 'string' && HOST_RE.test(env.HERMES_ACP_HOST.trim())) {
    out.sshHost = env.HERMES_ACP_HOST.trim();
  }
  if (typeof env.HERMES_REMOTE_CWD === 'string' && CWD_RE.test(env.HERMES_REMOTE_CWD.trim())) {
    out.sshCwd = env.HERMES_REMOTE_CWD.trim();
  }
  if (typeof env.HERMES_BINARY === 'string' && path.isAbsolute(env.HERMES_BINARY.trim())) {
    out.hermesPath = env.HERMES_BINARY.trim();
  }
  if (typeof env.HERMES_BASE_URL === 'string') {
    const url = normalizeBaseUrl(env.HERMES_BASE_URL);
    if (url) out.baseUrl = url;
  }
  return out;
}

function cleanField(key, value, errors) {
  if (key === 'mode') {
    if (value === 'local' || value === 'ssh' || value === 'http') return value;
    errors.push('mode');
    return undefined;
  }
  if (key === 'allowInsecureHttp') {
    if (typeof value === 'boolean') return value;
    errors.push('allowInsecureHttp');
    return undefined;
  }
  if (typeof value !== 'string') {
    errors.push(key);
    return undefined;
  }
  const v = value.trim();
  if (key === 'profile') {
    if (PROFILE_RE.test(v)) return v;
    errors.push('profile');
    return undefined;
  }
  if (key === 'hermesPath') {
    if (!v) return '';
    if (v.length <= MAX_PATH && path.isAbsolute(v)) return v;
    errors.push('hermesPath');
    return undefined;
  }
  if (key === 'sshHost') {
    if (!v) return '';
    if (HOST_RE.test(v) && v.length <= MAX_PATH) return v;
    errors.push('sshHost');
    return undefined;
  }
  if (key === 'sshCwd') {
    if (!v) return '';
    if (CWD_RE.test(v) && v.length <= MAX_PATH) return v;
    errors.push('sshCwd');
    return undefined;
  }
  if (key === 'sshPort') {
    if (!v) return '';
    if (/^\d{1,5}$/.test(v)) {
      const port = Number(v);
      if (port >= 1 && port <= 65535) return String(port);
    }
    errors.push('sshPort');
    return undefined;
  }
  if (key === 'sshIdentityFile') {
    if (!v) return '';
    if (v.length <= MAX_PATH && !/[\r\n\0]/.test(v) && (path.isAbsolute(v) || v.startsWith('~/'))) return v;
    errors.push('sshIdentityFile');
    return undefined;
  }
  if (key === 'sshProxyJump') {
    if (!v) return '';
    if (v.length <= 512 && /^[A-Za-z0-9._@:\[\],-]+$/.test(v) && !v.startsWith('-')) return v;
    errors.push('sshProxyJump');
    return undefined;
  }
  if (key === 'sshHermesPath') {
    if (!v) return '';
    if (v.length <= 512 && /^[A-Za-z0-9._\/~+@: -]+$/.test(v) && !v.startsWith('-') && !/[\r\n\0]/.test(v)) return v;
    errors.push('sshHermesPath');
    return undefined;
  }
  if (key === 'sshExtraArgs') {
    if (!v) return '';
    if (ssh.parseSshExtraArgs(v).ok) return v;
    errors.push('sshExtraArgs');
    return undefined;
  }
  if (key === 'sshProfile') {
    if (!v) return '';
    if (PROFILE_RE.test(v)) return v;
    errors.push('sshProfile');
    return undefined;
  }
  if (key === 'baseUrl') {
    if (!v) return '';
    const url = normalizeBaseUrl(v);
    if (url) return url;
    errors.push('baseUrl');
    return undefined;
  }
  if (key === 'cindyProviderId') {
    if (!v) return '';
    if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v)) return v;
    errors.push('cindyProviderId');
    return undefined;
  }
  if (key === 'syncScope') {
    if (v === 'url' || v === 'url+models' || v === 'full') return v;
    errors.push('syncScope');
    return undefined;
  }
  return undefined;
}

function readSaved(options) {
  try {
    const file = settingsFilePath(options);
    const st = fs.statSync(file);
    if (st.size > 16 * 1024) return {};
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
    const out = {};
    for (const key of Object.keys(DEFAULTS)) {
      if (!(key in data)) continue;
      const value = cleanField(key, data[key], []);
      if (value !== undefined) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

/** Effective configuration: saved settings first, then legacy environment, then defaults. */
function readConfig(options) {
  const env = (options && options.env) || process.env;
  const envCfg = envDefaults(env);
  const saved = readSaved(options);
  const defaults = Object.assign({}, DEFAULTS);
  if (!('profile' in saved) && !('profile' in envCfg)) {
    defaults.profile = paths.detectDefaultProfile({ home: options && options.home, env });
  }
  return Object.assign(defaults, envCfg, saved);
}

/** Validate a full configuration object from the settings page. */
function validateConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'invalid-config' };
  }
  const errors = [];
  const cfg = {};
  for (const key of Object.keys(DEFAULTS)) {
    const value = key in input ? cleanField(key, input[key], errors) : DEFAULTS[key];
    if (value === undefined) continue;
    cfg[key] = value;
  }
  if (errors.length) return { ok: false, error: 'invalid-' + errors[0] };
  const config = Object.assign({}, DEFAULTS, cfg);
  if (config.mode === 'ssh' && !config.sshHost) return { ok: false, error: 'invalid-sshHost' };
  if (config.mode === 'http' && !config.baseUrl) return { ok: false, error: 'invalid-baseUrl' };
  if (config.mode === 'http' && /^http:\/\//i.test(config.baseUrl)) {
    if (config.allowInsecureHttp !== true) return { ok: false, error: 'insecure-http-unconfirmed' };
  } else {
    config.allowInsecureHttp = false;
  }
  return { ok: true, config };
}

function writeConfig(config, options) {
  const file = settingsFilePath(options);
  const out = {};
  for (const key of Object.keys(DEFAULTS)) out[key] = config[key] !== undefined ? config[key] : DEFAULTS[key];
  writeFileAtomicSync(file, JSON.stringify(out, null, 2) + '\n', { mode: 0o600 });
  return out;
}

/** Find the `hermes` executable for local mode, honouring the configured path first. */
function findHermes(config, options) {
  const chosen = config.hermesPath;
  if (chosen) {
    return isExecutable(chosen, options)
      ? { path: chosen, source: 'chosen', error: null }
      : { path: null, source: 'chosen', error: 'The configured hermes path is not executable: ' + chosen };
  }
  for (const candidate of paths.hermesExecutableCandidates(options)) {
    if (isExecutable(candidate, options)) return { path: candidate, source: 'auto', error: null };
  }
  return { path: null, source: 'auto', error: 'hermes not found in PATH or known install locations' };
}

module.exports = {
  DEFAULTS,
  settingsFilePath,
  runtimeFilePath,
  normalizeBaseUrl,
  readConfig,
  validateConfig,
  writeConfig,
  findHermes,
  isExecutable,
  PROFILE_RE,
  HOST_RE,
  CWD_RE,
};
