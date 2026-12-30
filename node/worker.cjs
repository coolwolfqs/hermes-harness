'use strict';

const readline = require('node:readline');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { runProcess, spawnProcess } = require('./process.cjs');
const {
  readConfig, validateConfig, writeConfig, findHermes, isExecutable, runtimeFilePath, normalizeBaseUrl,
} = require('./config.cjs');
const { catalogFromPayload, NON_CHAT } = require('./model-catalog.cjs');
const { getScalar, setScalar, getMappingEntries, getMappingKeys, setMappingEntries } = require('./yaml-sync.cjs');
const paths = require('./paths.cjs');
const ssh = require('./ssh.cjs');
const { redactSensitiveText, sanitizeCheck, buildSuggestions, buildDiagnosticsReport } = require('./diagnostics-report.cjs');
const diagnosticsHistory = require('./diagnostics-history.cjs');
const healthHistory = require('./health-history.cjs');
const modelCache = require('./model-cache.cjs');
const statusCache = require('./status-cache.cjs');
const configTransfer = require('./config-transfer.cjs');
const supportBundle = require('./support-bundle.cjs');
const syncHistory = require('./sync-history.cjs');
const yamlBackup = require('./yaml-backup.cjs');
const yamlDiff = require('./yaml-diff.cjs');
const { errorResult, safeErrorMessage, createOperationId, toStructuredError } = require('./error-codes.cjs');
const { writeFileAtomicSync } = require('./fs-atomic.cjs');

const reply = (m) => process.stdout.write(JSON.stringify(m) + '\n');

function run(cmd, args, timeout) {
  return runProcess(cmd, args, timeout || 15000);
}

function short(text, max) {
  const s = String(text || '').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function delay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
}

/** Retry transient HTTP failures (network, 429, 5xx) without retrying auth errors. */
async function fetchWithTransientRetry(url, buildInit, attempts) {
  const total = typeof attempts === 'number' && attempts > 0 ? Math.floor(attempts) : 3;
  let lastError = null;
  for (let i = 0; i < total; i++) {
    try {
      const init = typeof buildInit === 'function' ? buildInit() : buildInit;
      const res = await fetch(url, init);
      if ((res.status === 429 || res.status >= 500) && i < total - 1) {
        try { await res.body?.cancel?.(); } catch { /* ignore */ }
        await delay(150 * Math.pow(2, i));
        continue;
      }
      return res;
    } catch (e) {
      lastError = e;
      if (i < total - 1) { await delay(150 * Math.pow(2, i)); continue; }
    }
  }
  throw lastError || new Error('fetch-failed');
}

// ---------------------------------------------------------------------------
// Local loopback bridge for HTTP API mode.
// The remote token is only kept in this worker's memory and attached to upstream
// requests here. The ACP entry talks to 127.0.0.1 and never sees the token.
// ---------------------------------------------------------------------------

const bridge = {
  server: null,
  port: 0,
  localToken: '',
  remoteBaseUrl: '',
  remoteToken: '',
  active: false,
};

function runtimeFile() {
  return runtimeFilePath();
}

function removeRuntimeFile() {
  try { fs.unlinkSync(runtimeFile()); } catch { /* absent */ }
}

function writeRuntimeFile() {
  const file = runtimeFile();
  writeFileAtomicSync(file, JSON.stringify({ port: bridge.port, token: bridge.localToken }) + '\n', { mode: 0o600 });
}

function closeBridge() {
  if (bridge.server) {
    try { bridge.server.close(); } catch { /* already closed */ }
    bridge.server = null;
  }
  bridge.active = false;
  bridge.port = 0;
  bridge.localToken = '';
  removeRuntimeFile();
}

function copyHeaders(src, drop) {
  const out = {};
  for (const [key, value] of Object.entries(src || {})) {
    const lower = key.toLowerCase();
    if (drop.has(lower)) continue;
    if (value !== undefined) out[key] = value;
  }
  return out;
}

const HOP_HEADERS = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
]);

function startBridgeServer() {
  if (bridge.server) return Promise.resolve(bridge.port);
  return new Promise((resolve, reject) => {
    const localToken = crypto.randomBytes(24).toString('hex');
    const server = http.createServer((req, res) => {
      const sendError = (status, message) => {
        if (res.headersSent) { res.end(); return; }
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message } }));
      };
      if (req.headers['x-cindy-hermes-bridge'] !== localToken) {
        req.resume();
        sendError(403, 'forbidden');
        return;
      }
      if (!bridge.active || !bridge.remoteBaseUrl || !bridge.remoteToken) {
        req.resume();
        sendError(503, 'Hermes HTTP bridge is not configured');
        return;
      }
      const reqUrl = req.url || '/';
      if (!reqUrl.startsWith('/') || /[\r\n]/.test(reqUrl)
          || reqUrl.includes('\\') || /(?:^|\/)\.\.(?:\/|\?|$)/.test(reqUrl)
          || /%2e%2e|%5c/i.test(reqUrl)
          || !/^\/(?:health(?:$|\?)|api\/|v1\/)/.test(reqUrl)) {
        req.resume();
        sendError(400, 'invalid or disallowed bridge path');
        return;
      }
      let target;
      try {
        target = new URL(bridge.remoteBaseUrl + reqUrl);
      } catch {
        req.resume();
        sendError(400, 'invalid target URL');
        return;
      }
      if (!target.href.startsWith(bridge.remoteBaseUrl + '/')) {
        req.resume();
        sendError(400, 'path escapes base URL');
        return;
      }
      const headers = copyHeaders(req.headers, new Set([
        ...HOP_HEADERS, 'host', 'authorization', 'x-cindy-hermes-bridge',
      ]));
      headers.authorization = 'Bearer ' + bridge.remoteToken;
      const client = target.protocol === 'https:' ? https : http;
      const upstream = client.request(target, { method: req.method, headers }, (upstreamRes) => {
        const outHeaders = copyHeaders(upstreamRes.headers, HOP_HEADERS);
        try {
          res.writeHead(upstreamRes.statusCode || 502, outHeaders);
          res.flushHeaders();
        } catch { /* client gone */ }
        upstreamRes.pipe(res);
        upstreamRes.on('error', () => { try { res.destroy(); } catch { /* ignore */ } });
      });
      upstream.on('error', (err) => {
        if (!res.headersSent) sendError(502, 'Hermes HTTP upstream error: ' + short(err && err.message, 200));
        else { try { res.destroy(); } catch { /* ignore */ } }
      });
      req.on('aborted', () => upstream.destroy());
      res.on('close', () => { if (!res.writableEnded) upstream.destroy(); });
      req.pipe(upstream);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      bridge.server = server;
      bridge.port = server.address().port;
      bridge.localToken = localToken;
      resolve(bridge.port);
    });
  });
}

function insecureHttpBlocked(cfg) {
  return cfg.mode === 'http' && /^http:\/\//i.test(cfg.baseUrl) && cfg.allowInsecureHttp !== true;
}

async function configureBridge(params, request) {
  const cfg = readConfig();
  if (cfg.mode !== 'http') {
    bridge.remoteBaseUrl = '';
    bridge.remoteToken = '';
    bridge.active = false;
    closeBridge();
    return { ok: true, active: false, mode: cfg.mode };
  }
  if (!cfg.baseUrl) {
    closeBridge();
    return { ok: false, error: 'missing-base-url' };
  }
  if (insecureHttpBlocked(cfg)) {
    bridge.remoteBaseUrl = '';
    bridge.remoteToken = '';
    bridge.active = false;
    closeBridge();
    return { ok: false, error: 'insecure-http-unconfirmed' };
  }
  const injected = request && request.cindy && request.cindy.secrets && request.cindy.secrets.hermes_api_token;
  const token = injected || (params && typeof params.token === 'string' ? params.token : '');
  if (!token) {
    bridge.remoteBaseUrl = cfg.baseUrl;
    bridge.remoteToken = '';
    bridge.active = false;
    closeBridge();
    return { ok: false, error: 'missing-token' };
  }
  bridge.remoteBaseUrl = cfg.baseUrl;
  bridge.remoteToken = token;
  bridge.active = true;
  await startBridgeServer();
  writeRuntimeFile();
  return { ok: true, active: true, mode: 'http', baseUrl: cfg.baseUrl, port: bridge.port };
}

async function httpStatus(cfg, token) {
  if (!cfg.baseUrl) {
    return { ok: false, mode: 'http', target: '', output: '', error: 'HTTP API base URL is not configured' };
  }
  if (insecureHttpBlocked(cfg)) {
    return { ok: false, mode: 'http', target: cfg.baseUrl, output: '', error: 'Plain HTTP API base URL requires explicit confirmation in plugin settings' };
  }
  if (!token) {
    return { ok: false, mode: 'http', target: cfg.baseUrl, output: '', error: 'HTTP API token is not configured in plugin settings' };
  }
  try {
    const healthRes = await fetchWithTransientRetry(cfg.baseUrl + '/health', () => ({ signal: AbortSignal.timeout(10000) }));
    const health = healthRes.ok ? await healthRes.json().catch(() => ({})) : {};
    const capRes = await fetchWithTransientRetry(cfg.baseUrl + '/v1/capabilities', () => ({
      headers: { Authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(10000),
    }));
    if (!capRes.ok) {
      const reason = (capRes.status === 401 || capRes.status === 403)
        ? 'HTTP API authentication failed (HTTP ' + capRes.status + ')'
        : 'HTTP API check failed (HTTP ' + capRes.status + ')';
      return { ok: false, mode: 'http', target: cfg.baseUrl, output: '', error: reason };
    }
    const version = typeof health.version === 'string' && health.version ? 'Hermes Agent v' + health.version : 'Hermes Agent';
    return { ok: true, mode: 'http', target: cfg.baseUrl, output: version + ' HTTP API' };
  } catch (e) {
    return { ok: false, mode: 'http', target: cfg.baseUrl, output: '', error: short((e && e.message) || e, 300) };
  }
}

function localProfileArgs(profile) {
  return profile && profile !== 'default' ? ['-p', profile] : [];
}

function resolveHostLabel(cfg) {
  if (!cfg || typeof cfg !== 'object') return '';
  if (cfg.mode === 'ssh') {
    const raw = String(cfg.sshHost || '').trim();
    const host = raw.includes('@') ? raw.split('@').pop() : raw;
    return short(host, 64);
  }
  if (cfg.mode === 'http' && cfg.baseUrl) {
    try { return short(new URL(cfg.baseUrl).host, 64); } catch { return ''; }
  }
  return short(String(os.hostname() || '').trim().replace(/\.local$/i, ''), 64);
}

function resolveTargetLabel(cfg, hostLabel) {
  const host = String(hostLabel || '').trim();
  if (!cfg || typeof cfg !== 'object') return host;
  if (cfg.mode === 'http') return host || 'http';
  const profile = String(cfg.mode === 'ssh' ? (cfg.sshProfile || 'default') : (cfg.profile || 'default')).trim();
  if (host && profile) return short(host + ' · ' + profile, 120);
  return short(host || profile, 120);
}

const LOCAL_VERSION_TIMEOUT_MS = 8000;
const LOCAL_ACP_CHECK_TIMEOUT_MS = 10000;

function cliTimeoutMs(envName, fallback) {
  const raw = parseInt(process.env[envName] || '', 10);
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(100, Math.min(raw, 120000));
}
const UPDATE_MARKER_NAME = '.hermes-update-in-progress';
const UPDATE_MARKER_MAX_AGE_MS = 4 * 60 * 60 * 1000;
const UPDATE_LOCK_RE = /another hermes update is already running|hermes update is already running|another update is already running|hermes-update-in-progress|update is already in progress/i;

function pidLooksAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return !!(e && e.code === 'EPERM');
  }
}

function detectLocalUpdateLock() {
  let root = paths.hermesHome();
  const parts = root.split(/[\\/]/);
  if (parts.length >= 2 && parts[parts.length - 2] === 'profiles') root = path.dirname(path.dirname(root));
  const marker = path.join(root, UPDATE_MARKER_NAME);
  let st;
  try { st = fs.statSync(marker); } catch { return null; }
  if (!st.isFile()) return null;
  const now = Date.now();
  let body = '';
  try {
    const fd = fs.openSync(marker, 'r');
    const buf = Buffer.alloc(512);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    body = buf.slice(0, n).toString('utf8');
  } catch { /* unreadable marker falls back to mtime */ }
  const lines = body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const pid = parseInt(lines[0] || '', 10);
  const startedSec = parseFloat(lines[1] || '');
  const startedAt = Number.isFinite(startedSec) && startedSec > 1e9 ? startedSec * 1000 : st.mtimeMs;
  if (now - startedAt > UPDATE_MARKER_MAX_AGE_MS) return null;
  if (Number.isInteger(pid) && pid > 0) {
    if (!pidLooksAlive(pid)) return null;
    return { active: true, pid, source: 'marker' };
  }
  if (now - st.mtimeMs < 5000) return { active: true, source: 'marker' };
  return null;
}

function textHasUpdateLock(value) {
  return UPDATE_LOCK_RE.test(String(value || ''));
}

function isTimedOutResult(result) {
  return !!(result && result.err && (result.err.killed === true || /timed out/i.test(String(result.err.message || ''))));
}

async function runLocalHermesChecks(binPath, cfg) {
  const started = Date.now();
  const markerLock = detectLocalUpdateLock();
  if (markerLock) {
    return {
      ok: false, updateLock: markerLock, version: '', acp: '',
      error: 'hermes-update-in-progress',
      timings: { versionMs: 0, acpCheckMs: 0, totalMs: Date.now() - started },
    };
  }
  const versionTimeout = cliTimeoutMs('HERMES_HARNESS_CLI_TIMEOUT_MS', LOCAL_VERSION_TIMEOUT_MS);
  const acpTimeout = cliTimeoutMs('HERMES_HARNESS_ACP_CHECK_TIMEOUT_MS', LOCAL_ACP_CHECK_TIMEOUT_MS);
  const versionStarted = Date.now();
  const versionTask = run(binPath, ['--version'], versionTimeout).then((r) => ({ r, ms: Date.now() - versionStarted }));
  const checkStarted = Date.now();
  const checkTask = run(binPath, localProfileArgs(cfg.profile).concat(['acp', '--check']), acpTimeout)
    .then((r) => ({ r, ms: Date.now() - checkStarted }));
  const [verWrap, checkWrap] = await Promise.all([versionTask, checkTask]);
  const ver = verWrap.r;
  const check = checkWrap.r;
  const version = (ver.stdout || '').trim().split('\n')[0] || '';
  const checkText = ((check.stdout || '') + '\n' + (check.stderr || '')).trim();
  const acp = checkText.split('\n').pop() || '';
  const timings = {
    versionMs: verWrap.ms,
    acpCheckMs: checkWrap.ms,
    totalMs: Date.now() - started,
  };
  const combined = [ver.stdout, ver.stderr, check.stdout, check.stderr].join('\n');
  if (textHasUpdateLock(combined)) {
    return {
      ok: false, updateLock: { active: true, source: 'output' }, version, acp, ver, check,
      error: 'hermes-update-in-progress', timings,
    };
  }
  return {
    ok: !ver.err && !check.err, version, acp, ver, check,
    updateLock: null, timings,
    timedOut: isTimedOutResult(ver) || isTimedOutResult(check),
  };
}

function updateLockStatusResult(mode, target, lock, timings) {
  return {
    ok: false,
    mode,
    target: target || '',
    output: '',
    error: 'Hermes update is in progress; wait for it to finish and try again.',
    errorCode: 'hermes-update-in-progress',
    retryable: true,
    updateLock: lock || { active: true },
    timings,
  };
}

async function performStatusCheck(cfg, request) {
  if (cfg.mode === 'http') {
    const injected = request && request.cindy && request.cindy.secrets && request.cindy.secrets.hermes_api_token;
    const token = injected || bridge.remoteToken || '';
    const started = Date.now();
    const result = await httpStatus(cfg, token);
    if (!result.timings) result.timings = { httpMs: Date.now() - started, totalMs: Date.now() - started };
    return result;
  }
  if (cfg.mode === 'ssh') {
    if (!cfg.sshHost) {
      return { ok: false, mode: 'ssh', target: '', output: '', error: 'SSH target is not configured (expected user@host)' };
    }
    const started = Date.now();
    const sshArgs = ssh.buildSshArgs(cfg, ssh.remoteStatusCommand(cfg), { connectTimeout: 6, alive: true });
    const r = await run('ssh', sshArgs, 20000);
    const ms = Date.now() - started;
    if (textHasUpdateLock([r.stdout, r.stderr, r.err && r.err.message].join('\n'))) {
      return updateLockStatusResult('ssh', cfg.sshHost, { active: true, source: 'output' }, { sshMs: ms, totalMs: ms });
    }
    const out = {
      ok: !r.err,
      mode: 'ssh',
      target: cfg.sshHost,
      output: short(r.stdout || r.stderr, 500),
      error: r.err ? short(r.stderr || r.err.message, 300) : undefined,
      timings: { sshMs: ms, totalMs: ms },
    };
    if (isTimedOutResult(r)) { out.errorCode = 'timeout'; out.retryable = true; }
    return out;
  }
  const found = findHermes(cfg);
  if (!found.path) {
    return { ok: false, mode: 'local', target: 'profile ' + cfg.profile, output: '', error: short(found.error, 300) };
  }
  const local = await runLocalHermesChecks(found.path, cfg);
  if (local.updateLock) {
    return updateLockStatusResult('local', 'profile ' + cfg.profile, local.updateLock, local.timings);
  }
  const ver = local.ver;
  const check = local.check;
  const out = {
    ok: !ver.err && !check.err,
    mode: 'local',
    target: 'profile ' + cfg.profile,
    output: [local.version, local.acp].filter(Boolean).join('\n'),
    error: (!ver.err && !check.err) ? undefined : short((ver.err ? ver.stderr || ver.err.message : check.stderr || check.err.message), 300),
    timings: local.timings,
  };
  if (local.version) out.version = local.version;
  if (local.timedOut) { out.errorCode = 'timeout'; out.retryable = true; }
  return out;
}

const statusMemoryCache = new Map();
const statusInFlight = new Map();

function statusCacheFile() {
  return paths.statusCacheFilePath();
}

function statusCacheKey(cfg, request) {
  let token = '';
  if (cfg.mode === 'http') {
    const injected = request && request.cindy && request.cindy.secrets && request.cindy.secrets.hermes_api_token;
    token = injected || bridge.remoteToken || '';
  }
  return statusCache.keyFor(cfg, token ? statusCache.tokenDigest(token) : '');
}

function statusLastSuccess(entry) {
  if (!entry || !entry.lastSuccessAt || !entry.lastSuccessResult) return null;
  const r = entry.lastSuccessResult;
  return {
    at: entry.lastSuccessAt,
    version: r.version || '',
    output: r.output || '',
    target: r.target || '',
    timings: r.timings || null,
  };
}

function statusEnvelope(entry, meta) {
  const result = entry && entry.result ? entry.result : {};
  return Object.assign({}, result, {
    cache: meta,
    failureCount: entry && Number.isInteger(entry.failureCount) ? entry.failureCount : 0,
    lastAttemptAt: meta && typeof meta.storedAt === 'number' ? meta.storedAt : null,
    lastSuccessAt: entry && entry.lastSuccessAt ? entry.lastSuccessAt : null,
    nextRetryAt: meta && meta.nextRetryAt ? meta.nextRetryAt : null,
    lastSuccess: statusLastSuccess(entry),
  });
}

async function runLiveStatus(cfg, request, key) {
  if (statusInFlight.has(key)) return statusInFlight.get(key);
  const task = (async () => {
    const started = Date.now();
    let result;
    try {
      result = await performStatusCheck(cfg, request);
    } catch (e) {
      result = {
        ok: false, mode: cfg.mode, target: '', output: '',
        error: safeErrorMessage(e, 300), errorCode: 'worker-failed',
      };
    }
    if (!result.timings) result.timings = { totalMs: Date.now() - started };
    const clean = statusCache.sanitizeResult(result);
    const storedAt = Date.now();
    const saved = statusCache.set(key, clean, { file: statusCacheFile(), now: storedAt });
    const entry = saved.record;
    if (statusMemoryCache.has(key)) statusMemoryCache.delete(key);
    statusMemoryCache.set(key, entry);
    if (statusMemoryCache.size > 64) {
      const oldestKey = statusMemoryCache.keys().next().value;
      if (oldestKey !== undefined) statusMemoryCache.delete(oldestKey);
    }
    return entry;
  })().finally(() => { statusInFlight.delete(key); });
  statusInFlight.set(key, task);
  return task;
}

async function getStatusWithCache(cfg, request, params) {
  const key = statusCacheKey(cfg, request);
  const force = !!(params && params.refresh === true);
  const now = Date.now();
  const fromMemory = statusMemoryCache.has(key);
  let entry = statusMemoryCache.get(key) || null;
  if (!entry) {
    const disk = statusCache.get(key, { file: statusCacheFile(), now });
    if (disk.record) {
      entry = disk.record;
      statusMemoryCache.set(key, entry);
    }
  }
  if (!force && entry) {
    const ttlMs = statusCache.ttlFor(entry.result, entry.failureCount);
    const ageMs = Math.max(0, now - entry.storedAt);
    const fresh = ageMs < ttlMs;
    const meta = {
      hit: true,
      source: fromMemory ? 'memory' : 'disk',
      ageMs,
      ttlMs,
      stale: !fresh,
      refreshing: statusInFlight.has(key),
      storedAt: entry.storedAt,
      nextRefreshAt: entry.storedAt + ttlMs,
      nextRetryAt: entry.result && entry.result.ok === true ? null : entry.storedAt + ttlMs,
    };
    if (fresh) return statusEnvelope(entry, meta);
    if (entry.result && entry.result.ok === true) {
      if (!statusInFlight.has(key)) {
        runLiveStatus(cfg, request, key).catch(() => {});
        meta.refreshing = true;
      }
      return statusEnvelope(entry, meta);
    }
  }
  const started = Date.now();
  const liveEntry = await runLiveStatus(cfg, request, key);
  const finished = Date.now();
  const ttlMs = statusCache.ttlFor(liveEntry.result, liveEntry.failureCount);
  return statusEnvelope(liveEntry, {
    hit: false,
    source: 'live',
    ageMs: 0,
    ttlMs,
    stale: false,
    refreshing: false,
    storedAt: liveEntry.storedAt,
    nextRefreshAt: liveEntry.storedAt + ttlMs,
    nextRetryAt: liveEntry.result && liveEntry.result.ok === true ? null : liveEntry.storedAt + ttlMs,
    totalMs: finished - started,
  });
}

function statusCacheSnapshot(cfg, request) {
  try {
    const key = statusCacheKey(cfg, request);
    let entry = statusMemoryCache.get(key) || null;
    if (!entry) {
      const disk = statusCache.get(key, { file: statusCacheFile(), now: Date.now() });
      if (disk.record) entry = disk.record;
    }
    if (!entry) return null;
    const ttlMs = statusCache.ttlFor(entry.result, entry.failureCount);
    return {
      ok: !!(entry.result && entry.result.ok === true),
      lastAttemptAt: entry.storedAt,
      lastSuccessAt: entry.lastSuccessAt || null,
      failureCount: entry.failureCount || 0,
      ttlMs,
      nextRetryAt: entry.result && entry.result.ok === true ? null : entry.storedAt + ttlMs,
      errorCode: (entry.result && entry.result.errorCode) || null,
    };
  } catch {
    return null;
  }
}

function httpModelToken(request) {
  const injected = request && request.cindy && request.cindy.secrets && request.cindy.secrets.hermes_api_token;
  return injected || bridge.remoteToken || '';
}

async function fetchHttpModels(cfg, token) {
  if (!cfg.baseUrl) throw new Error('invalid-baseUrl');
  if (insecureHttpBlocked(cfg)) throw new Error('insecure-http-unconfirmed');
  if (!token) throw new Error('missing-token');
  const res = await fetchWithTransientRetry(cfg.baseUrl + '/api/model/options', () => ({
    headers: { Authorization: 'Bearer ' + token, accept: 'application/json' },
    signal: AbortSignal.timeout(20000),
  }));
  if (!res.ok) throw new Error('model options endpoint HTTP ' + res.status);
  const catalog = catalogFromPayload(await res.json());
  return catalog.models;
}

function modelsFromAcpResult(result) {
  const data = result && typeof result === 'object' ? result : {};
  const out = [];
  const seen = new Set();
  const push = (rawId, rawName, rawDescription) => {
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (!id || seen.has(id)) return;
    seen.add(id);
    const name = typeof rawName === 'string' && rawName.trim() ? rawName.trim() : id;
    const entry = { id, name };
    if (typeof rawDescription === 'string' && rawDescription.trim()) entry.description = rawDescription.trim();
    out.push(entry);
  };
  const state = data.models && typeof data.models === 'object' ? data.models : null;
  const list = state && Array.isArray(state.availableModels) ? state.availableModels
    : (state && Array.isArray(state.available_models) ? state.available_models : []);
  for (const item of list) {
    if (typeof item === 'string') push(item, item);
    else if (item && typeof item === 'object') push(item.modelId || item.model_id || item.id, item.name, item.description);
  }
  if (!out.length && Array.isArray(data.configOptions)) {
    const option = data.configOptions.find((item) => item && item.id === 'model');
    if (option && Array.isArray(option.options)) {
      for (const item of option.options) {
        if (item && typeof item === 'object') push(item.value || item.id, item.name, item.description);
      }
    }
  }
  return out.slice(0, 200);
}

const remoteHomeCache = new Map();

async function resolveRemoteHomeCached(cfg) {
  const key = [cfg.sshHost, cfg.sshPort, cfg.sshIdentityFile, cfg.sshProxyJump, cfg.sshHermesPath, cfg.sshExtraArgs].join('\n');
  const cached = remoteHomeCache.get(key);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.home;
  const home = await ssh.resolveRemoteHome(cfg, { timeoutMs: 10000 });
  if (home) remoteHomeCache.set(key, { at: Date.now(), home });
  return home;
}

async function discoverAcpModels(cfg) {
  let cwd;
  if (cfg.mode === 'ssh') {
    if (!cfg.sshHost) return [];
    if (cfg.sshCwd) cwd = cfg.sshCwd;
    else {
      cwd = await resolveRemoteHomeCached(cfg);
      if (!cwd) return [];
    }
  } else {
    cwd = paths.homeDir();
  }
  return new Promise((resolve) => {
    let child = null;
    let timer = null;
    let settled = false;
    let buffer = '';
    let step = 0;
    const finish = (models) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (child) {
        try { child.stdin.end(); } catch { /* ignore */ }
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
        const killTimer = setTimeout(() => {
          try { if (child && !child.killed) child.kill('SIGKILL'); } catch { /* ignore */ }
        }, 1000);
        if (killTimer && typeof killTimer.unref === 'function') killTimer.unref();
      }
      resolve(Array.isArray(models) ? models : []);
    };
    try {
      if (cfg.mode === 'ssh') {
        if (!cfg.sshHost) { resolve([]); return; }
        const args = ssh.buildSshArgs(cfg, ssh.remoteHermesCommand(cfg, ssh.remoteProfileArgs(cfg).concat(['acp'])), { connectTimeout: 6, alive: true });
        child = spawnProcess('ssh', args, { stdio: ['pipe', 'pipe', 'pipe'] });
      } else {
        const found = findHermes(cfg);
        if (!found.path) { resolve([]); return; }
        child = spawnProcess(found.path, localProfileArgs(cfg.profile).concat(['acp']), { stdio: ['pipe', 'pipe', 'pipe'] });
      }
    } catch {
      resolve([]);
      return;
    }
    timer = setTimeout(() => finish([]), cfg.mode === 'ssh' ? 30000 : 20000);
    if (timer && typeof timer.unref === 'function') timer.unref();
    const send = (id, method, params) => {
      try { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); } catch { finish([]); }
    };
    const handleMessage = (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.id === 1 && step === 0) {
        if (msg.error) { finish([]); return; }
        step = 1;
        send(2, 'session/new', { cwd, mcpServers: [] });
        return;
      }
      if (msg.id === 2 && step === 1) {
        step = 2;
        finish(msg.error ? [] : modelsFromAcpResult(msg.result || {}));
      }
    };
    if (child.stdout) {
      child.stdout.on('data', (chunk) => {
        buffer += chunk.toString();
        let idx;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 1);
          if (line.trim()) handleMessage(line);
        }
      });
    }
    if (child.stderr) child.stderr.on('data', () => { /* discard diagnostics; never include credentials */ });
    child.on('error', () => finish([]));
    child.on('close', () => { if (!settled) finish([]); });
    if (child.stdin) child.stdin.on('error', () => finish([]));
    send(1, 'initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'cindy-hermes-models', version: '1.7.0' },
    });
  });
}

const modelsInFlight = new Map();
let modelRefreshTimer = null;
let modelRefreshTimerKey = '';

function clearModelRefreshTimer() {
  if (modelRefreshTimer !== null) {
    try { clearTimeout(modelRefreshTimer); } catch { /* ignore */ }
    modelRefreshTimer = null;
  }
  modelRefreshTimerKey = '';
}

/**
 * Schedule the next automatic catalog refresh from disk cache state.
 * Fresh caches refresh at TTL expiry; stale/failed caches retry on their
 * failure backoff. Empty caches wait for an explicit models request.
 * The timer is unref'ed so it never keeps the worker alive by itself.
 */
function scheduleModelRefresh(cfg, options) {
  clearModelRefreshTimer();
  if (!cfg || typeof setTimeout !== 'function') return null;
  const status = modelCache.statusFor(cfg, options);
  if (!status.hasCache && !status.lastError) return null;
  if (status.source === 'http' && !httpModelToken(null)) return null;
  const due = typeof status.nextRefreshAt === 'number' ? status.nextRefreshAt : Date.now();
  const now = Date.now();
  const timerKey = modelCache.keyFor(cfg);
  // Lightweight deterministic jitter for future scheduled refreshes avoids
  // synchronized bursts across restarted workers without delaying overdue refreshes.
  const jitter = due > now ? (parseInt(timerKey.slice(0, 4), 16) % 1500) : 0;
  const delay = Math.max(25, due - now) + jitter;
  modelRefreshTimerKey = timerKey;
  modelRefreshTimer = setTimeout(() => {
    modelRefreshTimer = null;
    modelRefreshTimerKey = '';
    runScheduledModelRefresh(cfg).catch(() => {});
  }, delay);
  if (modelRefreshTimer && typeof modelRefreshTimer.unref === 'function') modelRefreshTimer.unref();
  return { delay, due };
}

async function runScheduledModelRefresh(scheduledCfg) {
  const current = readConfig();
  if (modelCache.keyFor(current) !== modelCache.keyFor(scheduledCfg)) {
    scheduleModelRefresh(current);
    return;
  }
  if (current.mode === 'http' && !httpModelToken(null)) return;
  await refreshModels(current, current.mode === 'http' ? httpModelToken(null) : '', { background: true });
  scheduleModelRefresh(readConfig());
}

async function refreshModels(cfg, token, options) {
  const cacheKey = modelCache.keyFor(cfg);
  if (modelsInFlight.has(cacheKey)) return modelsInFlight.get(cacheKey);
  const task = (async () => {
    let models = [];
    try {
      if (cfg.mode === 'http') models = await fetchHttpModels(cfg, token);
      else models = await discoverAcpModels(cfg);
    } catch (e) {
      modelCache.recordFailure(cfg, (e && e.message) || e || 'model-discovery-failed');
      const existing = modelCache.getEntry(cfg);
      return existing && existing.models.length ? existing.models : [];
    }
    const stored = modelCache.recordSuccess(cfg, models);
    if (stored) return stored.models;
    const existing = modelCache.getEntry(cfg);
    modelCache.recordFailure(cfg, 'no-models-discovered');
    return existing && existing.models.length ? existing.models : [];
  })().finally(() => {
    modelsInFlight.delete(cacheKey);
    if (!options || options.background !== false) scheduleModelRefresh(readConfig());
  });
  modelsInFlight.set(cacheKey, task);
  return task;
}

async function listModels(cfg, request) {
  if (cfg.mode === 'http' && insecureHttpBlocked(cfg)) return [];
  const source = modelCache.sourceOf(cfg);
  if (source === 'ssh' && !cfg.sshHost) return [];
  const token = source === 'http' ? httpModelToken(request) : '';
  const now = Date.now();
  const policy = modelCache.policyFor(cfg);
  const entry = modelCache.getEntry(cfg);
  const hasModels = !!(entry && entry.models.length);
  if (hasModels && modelCache.isFresh(entry, policy, now)) return entry.models;
  if (entry && modelCache.shouldThrottleFailure(entry, policy, now)) return hasModels ? entry.models : [];
  if (hasModels) {
    // Serve the stale disk cache immediately and refresh in the background.
    refreshModels(cfg, token).catch(() => {});
    return entry.models;
  }
  return refreshModels(cfg, token);
}
async function setConfig(input) {
  const checked = validateConfig(input);
  if (!checked.ok) return { ok: false, error: checked.error };
  const next = checked.config;
  if (next.mode === 'local' && next.hermesPath) {
    if (!isExecutable(next.hermesPath)) return { ok: false, error: 'hermes-path-not-executable' };
    const ver = await run(next.hermesPath, ['--version'], 12000);
    if (ver.err) return { ok: false, error: 'hermes-path-not-runnable' };
  }
  writeConfig(next);
  scheduleModelRefresh(next);
  return { ok: true, config: next };
}

function exportConnectionConfig(params) {
  const resolved = diagnosticConfig(params);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  return configTransfer.exportConfig(resolved.cfg);
}

function exportSupportBundleResult(params) {
  const resolved = diagnosticConfig(params);
  const cfg = resolved.ok ? resolved.cfg : readConfig();
  return supportBundle.buildSupportBundle({
    config: cfg,
    pluginVersion: pluginVersion(),
  });
}

function previewImportedConfig(params) {
  const text = params && typeof params.text === 'string' ? params.text : '';
  const res = configTransfer.previewImport(text, { currentConfig: readConfig() });
  if (!res.ok) {
    res.structuredError = toStructuredError(res.error, res.error);
    res.suggestions = buildSuggestions({ ok: false, error: res.error, mode: '' });
  }
  return res;
}

function profileConfigPath(profile) {
  return paths.profileConfigPath(profile);
}

function pickRuntime(runtimes) {
  if (!runtimes || typeof runtimes !== 'object') return null;
  return runtimes.pi || runtimes['claude-code'] || runtimes.codex || Object.values(runtimes)[0] || null;
}

function modelsFromRuntime(runtime) {
  const list = runtime && Array.isArray(runtime.models) ? runtime.models : [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    let id = '';
    if (typeof item === 'string') id = item.trim();
    else if (item && typeof item === 'object') id = String(item.id || item.name || '').trim();
    if (!id || seen.has(id) || NON_CHAT.test(id)) continue;
    seen.add(id);
    out.push({ id });
  }
  return out;
}

function readCindyProviderBaseUrl(providerId) {
  let DatabaseSync;
  try { ({ DatabaseSync } = require('node:sqlite')); } catch { return { ok: false, error: 'sqlite-unavailable' }; }
  const files = paths.cindyDbCandidates();
  if (!files.length) return { ok: false, error: 'cindy-db-not-found' };
  let sawValidDb = false;
  let sawSchemaIssue = false;
  let sawInvalidProvider = false;
  let lastError = '';
  for (const file of files) {
    let db = null;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      try { db.exec('PRAGMA busy_timeout = 1500'); } catch { /* best effort */ }
      const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'custom_providers'").get();
      if (!table) { sawSchemaIssue = true; continue; }
      const columns = db.prepare('PRAGMA table_info(custom_providers)').all();
      if (!Array.isArray(columns) || !columns.some((col) => col && col.name === 'runtimes')) {
        sawSchemaIssue = true;
        continue;
      }
      sawValidDb = true;
      const row = db.prepare('SELECT runtimes FROM custom_providers WHERE id = ?').get(providerId);
      if (!row) continue;
      if (typeof row.runtimes !== 'string') { sawInvalidProvider = true; continue; }
      let runtimes;
      try { runtimes = JSON.parse(row.runtimes); } catch { sawInvalidProvider = true; continue; }
      if (!runtimes || typeof runtimes !== 'object') { sawInvalidProvider = true; continue; }
      const runtime = pickRuntime(runtimes);
      const url = normalizeBaseUrl(runtime && runtime.baseUrl);
      if (!url) { sawInvalidProvider = true; continue; }
      return { ok: true, baseUrl: url, models: modelsFromRuntime(runtime) };
    } catch (e) {
      lastError = safeErrorMessage(e);
    } finally {
      try { if (db) db.close(); } catch { /* ignore */ }
    }
  }
  if (sawValidDb) {
    if (sawInvalidProvider) return { ok: false, error: 'provider-base-url-invalid' };
    return { ok: true, baseUrl: null, models: [] };
  }
  if (sawSchemaIssue) return { ok: false, error: 'cindy-schema-unsupported' };
  return { ok: false, error: 'cindy-provider-read-failed', message: lastError };
}

function summarizeCindyProvider(row) {
  const id = String((row && row.id) || '').trim();
  if (!id) return null;
  const name = String((row && row.name) || '').trim() || id;
  let runtimes = null;
  try { runtimes = JSON.parse(row.runtimes); } catch { runtimes = null; }
  if (!runtimes || typeof runtimes !== 'object' || Array.isArray(runtimes)) {
    return { id, name, baseUrl: '', runtimeKeys: [], modelCount: 0, invalid: true };
  }
  const runtimeKeys = Object.keys(runtimes).filter((key) => runtimes[key] && typeof runtimes[key] === 'object' && !Array.isArray(runtimes[key]));
  const runtime = pickRuntime(runtimes);
  const baseUrl = normalizeBaseUrl(runtime && runtime.baseUrl) || '';
  const models = modelsFromRuntime(runtime);
  return { id, name, baseUrl, runtimeKeys, modelCount: models.length, invalid: !baseUrl };
}

function hermesProfileProvider(cfg) {
  const file = profileConfigPath((cfg && cfg.profile) || 'default');
  try {
    const text = fs.readFileSync(file, 'utf8');
    const provider = String(getScalar(text, ['model', 'provider']) || '').trim();
    if (provider) return { provider, source: 'model.provider' };
    const providers = getMappingKeys(text, ['providers']) || [];
    if (providers.length === 1) return { provider: String(providers[0]).trim(), source: 'providers' };
  } catch { /* profile config not readable */ }
  return { provider: '', source: '' };
}

function findCindyProviderMatch(providers, hermesProvider) {
  const name = String(hermesProvider || '').trim();
  if (!name) return null;
  const lower = name.toLowerCase();
  return providers.find((p) => String(p.id || '').toLowerCase() === lower)
    || providers.find((p) => p.name && String(p.name).toLowerCase() === lower)
    || null;
}

function autoMatchCindyProvider(providers, cfg) {
  const list = Array.isArray(providers) ? providers : [];
  const valid = list.filter((p) => p && p.id && !p.invalid);
  const hermes = hermesProfileProvider(cfg);
  const hermesMatch = findCindyProviderMatch(valid, hermes.provider);
  if (hermesMatch) {
    return {
      autoProviderId: hermesMatch.id,
      autoSource: 'hermes-profile',
      hermesProvider: hermes.provider,
      hermesProviderSource: hermes.source,
    };
  }
  const configured = String((cfg && cfg.cindyProviderId) || '').trim();
  if (configured) {
    const configuredMatch = valid.find((p) => p.id === configured);
    if (configuredMatch) {
      return { autoProviderId: configuredMatch.id, autoSource: 'configured', hermesProvider: hermes.provider, hermesProviderSource: hermes.source };
    }
  }
  const fallback = valid[0];
  if (fallback) {
    return {
      autoProviderId: fallback.id,
      autoSource: 'first-provider',
      hermesProvider: hermes.provider,
      hermesProviderSource: hermes.source,
    };
  }
  return {
    autoProviderId: configured || '',
    autoSource: configured ? 'fallback' : 'none',
    hermesProvider: hermes.provider,
    hermesProviderSource: hermes.source,
  };
}

function listCindyProviders(cfg) {
  let DatabaseSync;
  try { ({ DatabaseSync } = require('node:sqlite')); } catch { return { ok: false, error: 'sqlite-unavailable' }; }
  const files = paths.cindyDbCandidates();
  if (!files.length) return { ok: false, error: 'cindy-db-not-found' };
  const activeCfg = cfg || readConfig();
  let sawValidDb = false;
  let sawSchemaIssue = false;
  let lastError = '';
  let foundProviders = null;
  for (const file of files) {
    let db = null;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      try { db.exec('PRAGMA busy_timeout = 1500'); } catch { /* best effort */ }
      const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'custom_providers'").get();
      if (!table) { sawSchemaIssue = true; continue; }
      const columns = db.prepare('PRAGMA table_info(custom_providers)').all();
      if (!Array.isArray(columns)
          || !columns.some((col) => col && col.name === 'runtimes')
          || !columns.some((col) => col && col.name === 'id')
          || !columns.some((col) => col && col.name === 'name')) {
        sawSchemaIssue = true;
        continue;
      }
      sawValidDb = true;
      const order = columns.some((col) => col && col.name === 'sort_order') ? ' ORDER BY sort_order, id' : ' ORDER BY id';
      const rows = db.prepare('SELECT id, name, runtimes FROM custom_providers' + order).all();
      const providers = rows.map(summarizeCindyProvider).filter(Boolean);
      if (providers.length) { foundProviders = providers; break; }
    } catch (e) {
      lastError = safeErrorMessage(e);
    } finally {
      try { if (db) db.close(); } catch { /* ignore */ }
    }
  }
  if (!foundProviders && !sawValidDb) {
    if (sawSchemaIssue) return { ok: false, error: 'cindy-schema-unsupported' };
    return { ok: false, error: 'cindy-provider-read-failed', message: lastError };
  }
  const providers = foundProviders || [];
  const auto = autoMatchCindyProvider(providers, activeCfg);
  return Object.assign({ ok: true, providers }, auto);
}

function resolveEffectiveProvider(override, cfg) {
  const activeCfg = cfg || readConfig();
  const explicit = override !== undefined
    ? String(override == null ? '' : override).trim()
    : String(activeCfg.cindyProviderId || '').trim();
  if (explicit) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(explicit)) {
      return { ok: false, error: 'invalid-provider', providerId: explicit, auto: false };
    }
    return { ok: true, providerId: explicit, auto: false, autoSource: 'explicit', hermesProvider: '' };
  }
  const listed = listCindyProviders(activeCfg);
  if (!listed || !listed.ok) {
    const out = { ok: false, error: (listed && listed.error) || 'cindy-provider-read-failed', auto: true };
    if (listed && listed.message) out.message = listed.message;
    return out;
  }
  const providerId = listed.autoProviderId || '';
  if (!providerId) {
    return {
      ok: true,
      skipped: true,
      reason: 'no-provider-configured',
      providerId: '',
      auto: true,
      autoSource: 'none',
      hermesProvider: listed.hermesProvider || '',
    };
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(providerId)) {
    return { ok: false, error: 'invalid-provider', providerId, auto: true };
  }
  return {
    ok: true,
    providerId,
    auto: true,
    autoSource: listed.autoSource || 'fallback',
    hermesProvider: listed.hermesProvider || '',
  };
}

function parseSyncScope(value) {
  const scope = String(value == null ? '' : value).trim();
  return (scope === 'url' || scope === 'url+models' || scope === 'full') ? scope : '';
}

function readProfileConfig(cfg) {
  const file = profileConfigPath(cfg.profile);
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return { ok: false, error: 'config-not-found' };
    if (st.size > 4 * 1024 * 1024) return { ok: false, error: 'config-too-large' };
    return { ok: true, file, stat: st, text: fs.readFileSync(file, 'utf8') };
  } catch {
    return { ok: false, error: 'config-not-found' };
  }
}

function buildSyncPlan(cfg, providerId, scope, lookup, file) {
  const text = file.text;
  let nextText = text;
  const changes = [];
  const warnings = [];
  const modelProvider = getScalar(text, ['model', 'provider']) || '';
  const urlPaths = [['providers', providerId, 'base_url']];
  if (!modelProvider || modelProvider === providerId) urlPaths.push(['model', 'base_url']);
  for (const p of urlPaths) {
    const from = getScalar(text, p);
    if (from !== lookup.baseUrl) {
      nextText = setScalar(nextText, p, lookup.baseUrl);
      changes.push({ kind: 'baseUrl', path: p.join('.'), from, to: lookup.baseUrl });
    }
  }

  let modelsSummary = null;
  let syncedIds = [];
  if (scope !== 'url') {
    const existingMap = getMappingEntries(text, ['providers', providerId, 'models']);
    const existingEntries = existingMap ? existingMap.entries : [];
    const existingByKey = new Map(existingEntries.map((entry) => [entry.key, entry]));
    const existingKeys = existingEntries.map((entry) => entry.key);
    const sourceIds = (lookup.models || []).map((item) => item.id);
    if (!sourceIds.length) {
      warnings.push('no-models-in-source');
      syncedIds = existingKeys;
      modelsSummary = { sourceCount: 0, added: [], removed: [], kept: existingKeys, fromCount: existingKeys.length, toCount: existingKeys.length };
    } else {
      syncedIds = sourceIds;
      const added = sourceIds.filter((id) => !existingByKey.has(id));
      const removed = existingKeys.filter((id) => !sourceIds.includes(id));
      const kept = sourceIds.filter((id) => existingByKey.has(id));
      const sameOrder = existingEntries.length === sourceIds.length
        && existingKeys.every((key, index) => key === sourceIds[index]);
      if (!sameOrder) {
        const entries = sourceIds.map((id) => existingByKey.get(id) || { key: id });
        nextText = setMappingEntries(nextText, ['providers', providerId, 'models'], entries);
        changes.push({
          kind: 'models', path: 'providers.' + providerId + '.models',
          added, removed, kept, fromCount: existingKeys.length, toCount: sourceIds.length,
        });
      }
      modelsSummary = {
        sourceCount: sourceIds.length, added, removed, kept,
        fromCount: existingKeys.length, toCount: sourceIds.length,
      };
    }
  }

  if (scope === 'full') {
    const pool = syncedIds.length ? syncedIds : (lookup.models || []).map((item) => item.id);
    if (pool.length) {
      const currentDefault = getScalar(nextText, ['model', 'default']) || '';
      let targetDefault = currentDefault;
      if (!pool.includes(targetDefault)) targetDefault = pool[0];
      if (targetDefault && targetDefault !== currentDefault) {
        nextText = setScalar(nextText, ['model', 'default'], targetDefault);
        changes.push({ kind: 'defaultModel', path: 'model.default', from: currentDefault || null, to: targetDefault });
      }
      if (targetDefault) {
        const providerModel = getScalar(nextText, ['providers', providerId, 'model']) || '';
        if (providerModel !== targetDefault) {
          nextText = setScalar(nextText, ['providers', providerId, 'model'], targetDefault);
          changes.push({ kind: 'providerModel', path: 'providers.' + providerId + '.model', from: providerModel || null, to: targetDefault });
        }
      }
    }
  }

  return {
    ok: true,
    changed: nextText !== text,
    providerId,
    profile: cfg.profile,
    scope,
    baseUrl: lookup.baseUrl,
    changes,
    models: modelsSummary,
    warnings,
    nextText,
    file,
  };
}

function planForOutput(plan) {
  return {
    ok: true,
    changed: plan.changed,
    providerId: plan.providerId,
    profile: plan.profile,
    scope: plan.scope,
    baseUrl: plan.baseUrl,
    changes: plan.changes,
    models: plan.models,
    warnings: plan.warnings,
  };
}

function applyProfileOverride(cfg, params) {
  if (!params || typeof params.profile !== 'string' || !params.profile.trim()) return { ok: true, cfg };
  const profile = params.profile.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(profile)) return { ok: false, error: 'invalid-profile' };
  const next = Object.assign({}, cfg, { profile });
  return { ok: true, cfg: next };
}

async function syncPreview(params) {
  const configOverride = applyProfileOverride(readConfig(), params);
  if (!configOverride.ok) return { ok: false, error: configOverride.error };
  const cfg = configOverride.cfg;
  const override = params && typeof params.providerId === 'string' ? params.providerId : undefined;
  const resolved = resolveEffectiveProvider(override, cfg);
  if (resolved.ok && resolved.skipped) {
    return {
      ok: true,
      skipped: true,
      changed: false,
      reason: resolved.reason || 'no-provider-configured',
      auto: true,
      autoSource: 'none',
      hermesProvider: resolved.hermesProvider || '',
    };
  }
  if (!resolved.ok) {
    const out = { ok: false, error: resolved.error || 'invalid-provider', auto: !!resolved.auto };
    if (resolved.providerId) out.providerId = resolved.providerId;
    if (resolved.message) out.message = resolved.message;
    return out;
  }
  const providerId = resolved.providerId;
  const scope = parseSyncScope(params && params.syncScope != null ? params.syncScope : cfg.syncScope);
  if (!scope) return { ok: false, error: 'invalid-syncScope' };
  const lookup = readCindyProviderBaseUrl(providerId);
  if (!lookup || !lookup.ok) {
    const out = { ok: false, error: (lookup && lookup.error) || 'cindy-provider-read-failed', providerId };
    if (lookup && lookup.message) out.message = lookup.message;
    return out;
  }
  if (!lookup.baseUrl) return { ok: false, error: 'provider-not-found', providerId };
  const file = readProfileConfig(cfg);
  if (!file.ok) return { ok: false, error: file.error, providerId };
  const plan = buildSyncPlan(cfg, providerId, scope, lookup, file);
  return Object.assign(planForOutput(plan), {
    auto: resolved.auto,
    autoSource: resolved.autoSource,
    hermesProvider: resolved.hermesProvider,
  });
}

let profileWriteQueue = Promise.resolve();

function withProfileWriteLock(task) {
  const run = profileWriteQueue.then(task, task);
  profileWriteQueue = run.catch(() => {});
  return run;
}

async function performCindySync() {
  const cfg = readConfig();
  const resolved = resolveEffectiveProvider(undefined, cfg);
  if (resolved.ok && resolved.skipped) {
    return {
      ok: true,
      skipped: true,
      changed: false,
      reason: resolved.reason || 'no-provider-configured',
      auto: true,
      autoSource: 'none',
      hermesProvider: resolved.hermesProvider || '',
    };
  }
  if (!resolved.ok) {
    const out = { ok: false, error: resolved.error || 'invalid-provider', auto: !!resolved.auto };
    if (resolved.providerId) out.providerId = resolved.providerId;
    if (resolved.message) out.message = resolved.message;
    return out;
  }
  const providerId = resolved.providerId;
  const scope = parseSyncScope(cfg.syncScope || 'url');
  if (!scope) return { ok: false, error: 'invalid-syncScope', providerId };
  const autoMeta = { auto: resolved.auto, autoSource: resolved.autoSource, hermesProvider: resolved.hermesProvider };
  let lookup;
  try { lookup = readCindyProviderBaseUrl(providerId); }
  catch (e) {
    return { ok: false, error: 'cindy-provider-read-failed', providerId, message: safeErrorMessage(e) };
  }
  if (!lookup || !lookup.ok) {
    const out = { ok: false, error: (lookup && lookup.error) || 'cindy-provider-read-failed', providerId };
    if (lookup && lookup.message) out.message = lookup.message;
    return out;
  }
  if (!lookup.baseUrl) return { ok: false, error: 'provider-not-found', providerId };
  for (let attempt = 0; attempt < 3; attempt++) {
    const file = readProfileConfig(cfg);
    if (!file.ok) return { ok: false, error: file.error, providerId };
    const plan = buildSyncPlan(cfg, providerId, scope, lookup, file);
    if (!plan.changed) return Object.assign({ source: 'cindy' }, planForOutput(plan), autoMeta);
    let after;
    try { after = fs.statSync(file.file); } catch { return { ok: false, error: 'config-not-found', providerId }; }
    if (after.mtimeMs !== file.stat.mtimeMs || after.size !== file.stat.size) {
      if (attempt < 2) continue;
      return { ok: false, error: 'config-busy', providerId };
    }
    let backup;
    try { backup = yamlBackup.createBackup(cfg.profile, file.text); }
    catch (e) { backup = { ok: false, error: 'backup-failed', message: safeErrorMessage(e) }; }
    if (!backup || !backup.ok) {
      return { ok: false, error: 'backup-failed', providerId, message: backup && backup.message };
    }
    let mode = 0o600;
    try { mode = file.stat.mode & 0o777; } catch { /* default */ }
    const tmp = file.file + '.' + process.pid + '.' + attempt + '.tmp';
    try {
      fs.writeFileSync(tmp, plan.nextText, { mode });
      try { fs.chmodSync(tmp, mode); } catch { /* ignore */ }
      fs.renameSync(tmp, file.file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
      return { ok: false, error: 'config-write-failed', providerId, message: safeErrorMessage(e) };
    }
    return Object.assign({ source: 'cindy', backup: backup.name }, planForOutput(plan), autoMeta);
  }
  return { ok: false, error: 'config-busy', providerId };
}

async function syncFromCindy() {
  const startedAt = Date.now();
  const operationId = createOperationId('sync');
  let result;
  try {
    result = await withProfileWriteLock(() => performCindySync());
  } catch (e) {
    result = { ok: false, error: 'sync-failed', message: safeErrorMessage(e) };
  }
  if (!result || typeof result !== 'object') result = { ok: false, error: 'empty-result' };
  result = Object.assign({}, result, { operationId });
  if (result.ok === true && result.skipped === true) return result;
  if (result.ok !== true) {
    result.structuredError = toStructuredError(result.error || 'sync-failed', result.message || result.error, { operationId });
  }
  let cfg = readConfig();
  try {
    syncHistory.recordSync({
      operationId,
      at: Date.now(),
      ok: result.ok === true,
      providerId: result.providerId || '',
      profile: result.profile || cfg.profile || 'default',
      scope: result.scope || cfg.syncScope || 'url',
      changed: result.changed === true,
      changesCount: Array.isArray(result.changes) ? result.changes.length : 0,
      warnings: Array.isArray(result.warnings) ? result.warnings : [],
      auto: result.auto === true,
      autoSource: result.autoSource || '',
      baseUrl: result.baseUrl || '',
      error: result.ok === true ? '' : (result.error || 'sync-failed'),
      backup: result.backup || '',
      durationMs: Date.now() - startedAt,
    });
  } catch { /* history must never break sync */ }
  return result;
}

async function performSyncProvider(params) {
  const cfg = readConfig();
  const providerId = String((params && params.providerId) || cfg.cindyProviderId || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(providerId)) return { ok: false, error: 'invalid-provider' };
  const baseUrl = normalizeBaseUrl(params && params.baseUrl);
  if (!baseUrl) return { ok: false, error: 'invalid-base-url' };
  const file = profileConfigPath(cfg.profile);
  for (let attempt = 0; attempt < 3; attempt++) {
    let text;
    let before;
    try {
      before = fs.statSync(file);
      if (!before.isFile()) return { ok: false, error: 'config-not-found' };
      if (before.size > 4 * 1024 * 1024) return { ok: false, error: 'config-too-large' };
      text = fs.readFileSync(file, 'utf8');
    } catch {
      return { ok: false, error: 'config-not-found' };
    }
    let changed = false;
    const modelProvider = getScalar(text, ['model', 'provider']) || '';
    const yamlPaths = [['providers', providerId, 'base_url']];
    if (!modelProvider || modelProvider === providerId) yamlPaths.push(['model', 'base_url']);
    for (const p of yamlPaths) {
      if (getScalar(text, p) !== baseUrl) {
        text = setScalar(text, p, baseUrl);
        changed = true;
      }
    }
    if (!changed) return { ok: true, changed: false, providerId, baseUrl, profile: cfg.profile };
    let after;
    try { after = fs.statSync(file); } catch { return { ok: false, error: 'config-not-found' }; }
    if (after.mtimeMs !== before.mtimeMs || after.size !== before.size) {
      if (attempt < 2) continue;
      return { ok: false, error: 'config-busy' };
    }
    let backup;
    try { backup = yamlBackup.createBackup(cfg.profile, fs.readFileSync(file, 'utf8')); }
    catch (e) { backup = { ok: false, error: 'backup-failed', message: safeErrorMessage(e) }; }
    if (!backup || !backup.ok) return { ok: false, error: 'backup-failed', message: backup && backup.message };
    let mode = 0o600;
    try { mode = before.mode & 0o777; } catch { /* default */ }
    const tmp = file + '.' + process.pid + '.' + attempt + '.tmp';
    try {
      fs.writeFileSync(tmp, text, { mode });
      try { fs.chmodSync(tmp, mode); } catch { /* ignore */ }
      fs.renameSync(tmp, file);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
      return { ok: false, error: 'config-write-failed', message: safeErrorMessage(e) };
    }
    return { ok: true, changed: true, providerId, baseUrl, profile: cfg.profile, backup: backup.name };
  }
  return { ok: false, error: 'config-busy' };
}

async function syncProvider(params) {
  return withProfileWriteLock(() => performSyncProvider(params));
}

function listProfileBackups(params) {
  const cfg = readConfig();
  const override = applyProfileOverride(cfg, params);
  if (!override.ok) return override;
  const profile = override.cfg.profile || 'default';
  const listed = yamlBackup.listBackups(profile);
  return Object.assign({ ok: true, profile }, listed.ok ? listed : { backups: [] }, listed.ok ? {} : { error: listed.error });
}

function previewProfileBackup(params) {
  const cfg = readConfig();
  const override = applyProfileOverride(cfg, params);
  if (!override.ok) return override;
  const profile = override.cfg.profile || 'default';
  const name = params && typeof params.name === 'string' ? params.name.trim() : '';
  const backup = yamlBackup.readBackup(profile, name);
  if (!backup || !backup.ok) return { ok: false, error: (backup && backup.error) || 'backup-not-found' };
  const file = profileConfigPath(profile);
  let currentText = '';
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return { ok: false, error: 'config-not-found' };
    if (stat.size > 4 * 1024 * 1024) return { ok: false, error: 'config-too-large' };
    currentText = fs.readFileSync(file, 'utf8');
  } catch {
    return { ok: false, error: 'config-not-found' };
  }
  const diff = yamlDiff.diffYaml(currentText, backup.text);
  return Object.assign({
    ok: true,
    name: backup.name,
    profile,
    backupCreatedAt: backup.createdAt || 0,
    backupSize: backup.size,
    currentSize: Buffer.byteLength(currentText, 'utf8'),
  }, diff);
}

async function performRestoreProfileBackup(params) {
  const cfg = readConfig();
  const override = applyProfileOverride(cfg, params);
  if (!override.ok) return override;
  const profile = override.cfg.profile || 'default';
  const name = params && typeof params.name === 'string' ? params.name.trim() : '';
  const backup = yamlBackup.readBackup(profile, name);
  if (!backup || !backup.ok) return { ok: false, error: (backup && backup.error) || 'backup-not-found' };
  const file = profileConfigPath(profile);
  let currentText = '';
  let mode = 0o600;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return { ok: false, error: 'config-not-found' };
    if (stat.size > 4 * 1024 * 1024) return { ok: false, error: 'config-too-large' };
    currentText = fs.readFileSync(file, 'utf8');
    mode = stat.mode & 0o777;
  } catch {
    return { ok: false, error: 'config-not-found' };
  }
  let safety = null;
  try { safety = yamlBackup.createBackup(profile, currentText); } catch { safety = null; }
  const tmp = file + '.' + process.pid + '.restore.tmp';
  try {
    fs.writeFileSync(tmp, backup.text, { mode });
    try { fs.chmodSync(tmp, mode); } catch { /* ignore */ }
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    return { ok: false, error: 'config-write-failed', message: safeErrorMessage(e) };
  }
  return {
    ok: true,
    restored: name,
    profile,
    safetyBackup: safety && safety.ok ? safety.name : '',
  };
}

async function restoreProfileBackup(params) {
  return withProfileWriteLock(() => performRestoreProfileBackup(params));
}

function listProfilesResult() {
  return { ok: true, profiles: paths.listHermesProfiles() };
}

async function probeLocal(cfg) {
  const checks = [];
  const profileList = paths.listHermesProfiles();
  const profiles = profileList.map((p) => p.id);
  const selected = profileList.find((p) => p.id === (cfg.profile || 'default'));
  checks.push({
    id: 'profiles', ok: !!(selected && selected.exists), value: profiles,
    selected: cfg.profile || 'default',
    error: selected && selected.exists ? undefined : 'profile-config-not-found',
  });
  const found = findHermes(cfg);
  let version = '';
  let acp = '';
  let timings = null;
  let updateLock = null;
  let timedOut = false;
  if (!found.path) {
    checks.push({ id: 'hermes', ok: false, error: short(found.error, 200) });
    checks.push({ id: 'acp', ok: false, error: 'hermes-not-found' });
  } else {
    const local = await runLocalHermesChecks(found.path, cfg);
    timings = local.timings;
    updateLock = local.updateLock || null;
    timedOut = local.timedOut === true;
    if (updateLock) {
      checks.push({ id: 'hermes', ok: false, value: '', error: 'hermes-update-in-progress' });
      checks.push({ id: 'acp', ok: false, value: '', error: 'hermes-update-in-progress' });
    } else {
      const ver = local.ver;
      const check = local.check;
      version = local.version || '';
      acp = local.acp || '';
      checks.push({
        id: 'hermes', ok: !ver.err && !!version, value: version,
        error: ver.err ? short(ver.stderr || ver.err.message, 200) : undefined,
      });
      checks.push({
        id: 'acp', ok: !check.err && /ok/i.test(acp), value: acp,
        error: check.err || !/ok/i.test(acp) ? short(check.stderr || acp || check.err.message, 200) : undefined,
      });
    }
  }
  const ok = checks.every((c) => c.ok);
  const out = {
    ok, mode: 'local', target: 'profile ' + (cfg.profile || 'default'), version, profiles,
    remoteWorkspace: { supported: true }, checks,
    error: ok ? undefined : (updateLock ? 'hermes-update-in-progress' : ((checks.find((c) => !c.ok) || {}).error || 'probe-failed')),
  };
  if (timings) out.timings = timings;
  if (updateLock) out.updateLock = updateLock;
  if (timedOut) { out.errorCode = 'timeout'; }
  return out;
}

async function probeSsh(cfg) {
  if (!cfg.sshHost) return { ok: false, mode: 'ssh', target: '', error: 'invalid-sshHost', checks: [] };
  const configured = String(cfg.sshHermesPath || '').trim();
  const init = configured ? 'HBIN=' + ssh.shellQuoteHomePath(configured) : 'HBIN=$(command -v hermes 2>/dev/null || true)';
  const script = [
    "printf 'HOME=%s\\n' \"$HOME\"",
    init,
    "printf 'HERMES=%s\\n' \"$HBIN\"",
    'if [ -n "$HBIN" ]; then',
    '  "$HBIN" --version 2>&1 | head -1 | sed \'s/^/VERSION=/\'',
    '  "$HBIN" acp --check 2>&1 | tail -1 | sed \'s/^/ACP=/\'',
    'fi',
    'if [ -f "$HOME/.hermes/config.yaml" ]; then printf \'PROFILE=default\\n\'; fi',
    'if [ -d "$HOME/.hermes/profiles" ]; then',
    '  for d in "$HOME/.hermes/profiles"/*; do',
    '    [ -d "$d" ] || continue',
    '    printf \'PROFILE=%s\\n\' "$(basename "$d")"',
    '  done',
    'fi',
  ].join('\n');
  const args = ssh.buildSshArgs(cfg, script, { connectTimeout: 8, alive: true });
  const r = await run('ssh', args, 20000);
  const out = r.stdout || '';
  let home = '';
  let hermesPath = '';
  let version = '';
  let acp = '';
  const profiles = [];
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith('HOME=')) home = line.slice(5).trim();
    else if (line.startsWith('HERMES=')) hermesPath = line.slice(7).trim();
    else if (line.startsWith('VERSION=')) version = line.slice(8).trim();
    else if (line.startsWith('ACP=')) acp = line.slice(4).trim();
    else if (line.startsWith('PROFILE=')) {
      const name = line.slice(8).trim();
      if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) && !paths.isScratchProfileName(name) && !profiles.includes(name)) profiles.push(name);
    }
  }
  const checks = [];
  checks.push({ id: 'home', ok: /^\/[^\r\n\0]*$/.test(home), value: home, error: /^\/[^\r\n\0]*$/.test(home) ? undefined : 'remote-home-unavailable' });
  checks.push({
    id: 'hermes', ok: !!hermesPath && !!version, value: version, path: hermesPath,
    error: hermesPath && version ? undefined : 'hermes-not-found',
  });
  const selectedProfile = String(cfg.sshProfile || '').trim() || 'default';
  const profileOk = selectedProfile === 'default' || profiles.includes(selectedProfile);
  checks.push({
    id: 'profiles', ok: profileOk, value: profiles, selected: selectedProfile,
    error: profileOk ? undefined : 'ssh-profile-not-found',
  });
  checks.push({ id: 'acp', ok: !!acp && /ok/i.test(acp), value: acp, error: acp && /ok/i.test(acp) ? undefined : 'acp-check-failed' });
  const sshOk = !r.err;
  const ok = sshOk && checks.every((c) => c.ok);
  return {
    ok, mode: 'ssh', target: cfg.sshHost, home, hermesPath, version, profiles,
    remoteWorkspace: { supported: true }, checks,
    error: ok ? undefined : short(r.stderr || r.err && r.err.message || (checks.find((c) => !c.ok) || {}).error || 'probe-failed', 300),
  };
}

async function probeHttp(cfg, request) {
  const checks = [];
  const baseUrl = normalizeBaseUrl(cfg.baseUrl);
  if (!baseUrl) {
    checks.push({ id: 'baseUrl', ok: false, error: 'invalid-baseUrl' });
    return { ok: false, mode: 'http', target: cfg.baseUrl || '', error: 'invalid-baseUrl', checks };
  }
  checks.push({ id: 'baseUrl', ok: true, value: baseUrl });
  if (insecureHttpBlocked(cfg)) {
    checks.push({ id: 'security', ok: false, error: 'insecure-http-unconfirmed' });
    return { ok: false, mode: 'http', target: baseUrl, error: 'insecure-http-unconfirmed', checks };
  }
  const injected = request && request.cindy && request.cindy.secrets && request.cindy.secrets.hermes_api_token;
  const token = injected || bridge.remoteToken || '';
  if (!token) {
    checks.push({ id: 'token', ok: false, error: 'missing-token' });
    return { ok: false, mode: 'http', target: baseUrl, error: 'missing-token', checks };
  }
  checks.push({ id: 'token', ok: true });

  let version = '';
  let healthOk = false;
  let healthError = '';
  try {
    const res = await fetchWithTransientRetry(baseUrl + '/health', () => ({ signal: AbortSignal.timeout(10000) }));
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      if (typeof data.version === 'string') version = data.version;
      healthOk = data.status === 'ok' || !!version || res.status === 200;
    } else {
      healthError = 'HTTP ' + res.status;
    }
  } catch (e) {
    healthError = short((e && e.message) || e, 200);
  }
  checks.push({ id: 'health', ok: healthOk, value: version ? 'v' + version : 'ok', error: healthOk ? undefined : healthError || 'health-check-failed' });

  let caps = null;
  let capsOk = false;
  let capsError = '';
  try {
    const res = await fetchWithTransientRetry(baseUrl + '/v1/capabilities', () => ({
      headers: { Authorization: 'Bearer ' + token, accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    }));
    if (res.ok) {
      caps = await res.json().catch(() => ({}));
      capsOk = !!caps && typeof caps === 'object';
    } else {
      capsError = (res.status === 401 || res.status === 403) ? 'HTTP ' + res.status + ' authentication failed' : 'HTTP ' + res.status;
    }
  } catch (e) {
    capsError = short((e && e.message) || e, 200);
  }
  checks.push({ id: 'capabilities', ok: capsOk, value: caps && caps.object ? caps.object : 'ok', error: capsOk ? undefined : capsError || 'capabilities-check-failed' });

  let modelCount = 0;
  let currentModel = '';
  let currentProvider = '';
  let modelsOk = false;
  let modelsError = '';
  try {
    const res = await fetchWithTransientRetry(baseUrl + '/api/model/options', () => ({
      headers: { Authorization: 'Bearer ' + token, accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    }));
    if (res.ok) {
      const catalog = catalogFromPayload(await res.json());
      modelCount = catalog.models.length;
      currentModel = catalog.currentModel || '';
      currentProvider = catalog.currentProvider || '';
      modelsOk = true;
    } else {
      modelsError = 'HTTP ' + res.status;
    }
  } catch (e) {
    modelsError = short((e && e.message) || e, 200);
  }
  checks.push({ id: 'models', ok: modelsOk, value: modelCount + ' models', error: modelsOk ? undefined : modelsError || 'models-check-failed' });

  const runtime = caps && caps.runtime && typeof caps.runtime === 'object' ? caps.runtime : {};
  const featureCount = caps && caps.features && typeof caps.features === 'object' ? Object.keys(caps.features).length : 0;
  const sessionCapsObj = caps && caps.agentCapabilities && caps.agentCapabilities.sessionCapabilities
    && typeof caps.agentCapabilities.sessionCapabilities === 'object'
    ? caps.agentCapabilities.sessionCapabilities
    : (caps && caps.sessionCapabilities && typeof caps.sessionCapabilities === 'object' ? caps.sessionCapabilities : null);
  const capabilitiesSummary = caps ? {
    version: typeof caps.version === 'string' ? redactSensitiveText(caps.version).slice(0, 64) : (version || ''),
    runtimeMode: typeof runtime.mode === 'string' ? redactSensitiveText(runtime.mode).slice(0, 32) : '',
    toolExecution: typeof runtime.tool_execution === 'string' ? redactSensitiveText(runtime.tool_execution).slice(0, 32) : '',
    featureCount,
    sessionCapabilities: sessionCapsObj
      ? Object.keys(sessionCapsObj).filter((k) => sessionCapsObj[k] !== false).sort().slice(0, 12)
      : [],
  } : null;
  const remoteWorkspace = {
    supported: false,
    reason: 'http-api-server-side-tools',
    runtimeMode: typeof runtime.mode === 'string' ? runtime.mode : '',
    toolExecution: typeof runtime.tool_execution === 'string' ? runtime.tool_execution : '',
    featureCount,
  };
  const ok = checks.every((c) => c.ok);
  const out = {
    ok, mode: 'http', target: baseUrl, version, modelCount, currentModel, currentProvider,
    remoteWorkspace, checks,
    error: ok ? undefined : ((checks.find((c) => !c.ok) || {}).error || 'probe-failed'),
  };
  if (capabilitiesSummary) out.capabilitiesSummary = capabilitiesSummary;
  return out;
}

async function probeEnvironment(params, request) {
  const base = readConfig();
  let cfg = base;
  if (params && params.config && typeof params.config === 'object') {
    const checked = validateConfig(Object.assign({}, base, params.config));
    if (!checked.ok) return { ok: false, error: checked.error, checks: [] };
    cfg = checked.config;
  }
  if (cfg.mode === 'ssh') return probeSsh(cfg);
  if (cfg.mode === 'http') return probeHttp(cfg, request);
  return probeLocal(cfg);
}

async function discoverSetup(params) {
  const base = readConfig();
  let cfg = base;
  if (params && params.config && typeof params.config === 'object') {
    const checked = validateConfig(Object.assign({}, base, params.config));
    if (checked.ok) cfg = checked.config;
  }
  const localCfg = Object.assign({}, cfg, { mode: 'local' });
  let found = findHermes(localCfg);
  let autoFallback = false;
  if (!found.path && localCfg.hermesPath) {
    const auto = findHermes(Object.assign({}, localCfg, { hermesPath: '' }));
    if (auto.path) { found = auto; autoFallback = true; }
  }
  const profiles = paths.listHermesProfiles();
  const existing = profiles.filter((p) => p.exists).map((p) => p.id);
  let recommendedProfile = 'default';
  if (existing.includes('cindy')) recommendedProfile = 'cindy';
  else if (existing.includes('default')) recommendedProfile = 'default';
  else if (existing.length) recommendedProfile = existing[0];
  const configPath = profileConfigPath(recommendedProfile);
  const hostLabel = resolveHostLabel({ mode: 'local' });
  const targetLabel = resolveTargetLabel({ mode: 'local', profile: recommendedProfile }, hostLabel);
  const profileProvider = hermesProfileProvider({ profile: recommendedProfile });
  const localChecks = [
    {
      id: 'hermes', ok: !!found.path, value: found.path || '',
      error: found.path ? undefined : short(found.error || 'hermes-not-found', 200),
    },
    {
      id: 'profiles', ok: existing.length > 0,
      value: profiles.map((p) => ({ id: p.id, exists: p.exists })),
      selected: recommendedProfile,
      error: existing.length ? undefined : 'profile-config-not-found',
    },
  ];
  const ready = !!(found.path && existing.length);
  return {
    ok: true,
    ready,
    mode: 'local',
    hostLabel,
    targetLabel,
    hermesHome: paths.hermesHome(),
    configPath,
    profiles,
    hermes: {
      path: found.path || '',
      source: found.source || '',
      found: !!found.path,
      autoFallback,
      error: found.path ? undefined : short(found.error || 'hermes-not-found', 200),
    },
    hermesProvider: profileProvider.provider || '',
    recommended: {
      mode: 'local',
      profile: recommendedProfile,
      hermesPath: found.path || '',
      cindyProviderId: cfg.cindyProviderId || '',
      syncScope: cfg.syncScope || 'url',
    },
    checks: localChecks,
    error: ready ? undefined : ((localChecks.find((c) => !c.ok) || {}).error || 'probe-failed'),
  };
}

const gatewayProbeCache = new Map();

async function probeLocalGateway(foundPath, cfg, force) {
  const key = [foundPath, cfg.profile || 'default'].join('\n');
  const cached = gatewayProbeCache.get(key);
  if (!force && cached && Date.now() - cached.at < 30000) return cached.value;
  const started = Date.now();
  const r = await run(foundPath, localProfileArgs(cfg.profile).concat(['status']), 8000);
  const text = redactSensitiveText(((r.stdout || '') + '\n' + (r.stderr || '')).trim());
  let state = 'unknown';
  if (/gateway[^\n]{0,40}(running|✓|✔|ok)/i.test(text) || /gateway\s*[:=]\s*(running|✓|✔|ok)/i.test(text)) state = 'running';
  else if (/gateway[^\n]{0,40}(stopped|not running|failed|error)/i.test(text)) state = 'stopped';
  else if (!r.err && /\brunning\b/i.test(text)) state = 'running';
  const value = {
    state,
    ok: state === 'running',
    probed: true,
    ms: Date.now() - started,
  };
  if (state === 'unknown' && r.err) value.error = short(r.err.message || (r.err.killed ? 'timeout' : 'gateway-status-failed'), 160);
  if (state !== 'unknown' && text) value.detail = short(text.split(/\r?\n/).find((line) => /gateway/i.test(line)) || '', 160);
  gatewayProbeCache.set(key, { at: Date.now(), value });
  if (gatewayProbeCache.size > 16) {
    const oldest = gatewayProbeCache.keys().next().value;
    if (oldest !== undefined) gatewayProbeCache.delete(oldest);
  }
  return value;
}

function summarizeDriftChanges(changes) {
  const kinds = [];
  const addKind = (kind) => { if (!kinds.includes(kind)) kinds.push(kind); };
  let baseUrlChanged = false;
  let defaultModelChanged = false;
  let models = null;
  for (const change of Array.isArray(changes) ? changes : []) {
    if (!change) continue;
    if (change.kind === 'baseUrl') {
      baseUrlChanged = true;
      addKind('baseUrl');
    } else if (change.kind === 'models') {
      addKind('models');
      const prev = models || { added: 0, removed: 0 };
      models = {
        added: prev.added + (Array.isArray(change.added) ? change.added.length : 0),
        removed: prev.removed + (Array.isArray(change.removed) ? change.removed.length : 0),
      };
    } else if (change.kind === 'defaultModel' || change.kind === 'providerModel') {
      defaultModelChanged = true;
      addKind('defaultModel');
    }
  }
  return { changed: kinds.length > 0, kinds, baseUrlChanged, models, defaultModelChanged };
}

function detectProviderDrift(cfg) {
  if (!cfg || cfg.mode !== 'local') {
    return { state: 'unknown', checked: false, reason: 'mode-unsupported' };
  }
  const resolved = resolveEffectiveProvider(undefined, cfg);
  if (resolved && resolved.ok === true && resolved.skipped === true) {
    return {
      state: 'skipped', checked: true, reason: resolved.reason || 'no-provider-configured',
      providerId: '', auto: true, autoSource: 'none', hermesProvider: resolved.hermesProvider || '',
    };
  }
  if (!resolved || resolved.ok !== true) {
    const error = (resolved && resolved.error) || 'provider-not-found';
    const unavailable = error === 'cindy-db-not-found' || error === 'cindy-schema-unsupported';
    return {
      state: unavailable ? 'unknown' : 'degraded', checked: true, providerId: (resolved && resolved.providerId) || '',
      error,
      auto: true, autoSource: (resolved && resolved.autoSource) || '',
    };
  }
  const providerId = resolved.providerId;
  const scope = parseSyncScope(cfg.syncScope || 'url');
  if (!scope) {
    return {
      state: 'degraded', checked: true, providerId, error: 'invalid-syncScope',
      auto: resolved.auto, autoSource: resolved.autoSource, hermesProvider: resolved.hermesProvider,
    };
  }
  const base = {
    checked: true, providerId, scope,
    auto: resolved.auto, autoSource: resolved.autoSource, hermesProvider: resolved.hermesProvider,
  };
  const lookup = readCindyProviderBaseUrl(providerId);
  if (!lookup || lookup.ok !== true) {
    const error = (lookup && lookup.error) || 'cindy-provider-read-failed';
    const unavailable = error === 'cindy-db-not-found' || error === 'cindy-schema-unsupported';
    return Object.assign({}, base, {
      state: unavailable ? 'unknown' : 'degraded', error,
    });
  }
  if (!lookup.baseUrl) return Object.assign({}, base, { state: 'degraded', error: 'provider-not-found' });
  const file = readProfileConfig(cfg);
  if (!file || file.ok !== true) {
    return Object.assign({}, base, { state: 'unknown', error: (file && file.error) || 'config-not-found' });
  }
  let plan;
  try {
    plan = buildSyncPlan(cfg, providerId, scope, lookup, file);
  } catch (e) {
    return Object.assign({}, base, { state: 'degraded', error: safeErrorMessage(e, 120) });
  }
  const drift = summarizeDriftChanges(plan.changes);
  return Object.assign({}, base, { state: drift.changed ? 'drift' : 'healthy' },
    drift.changed ? { drift } : {});
}

function cachedLocalGateway(foundPath, cfg) {
  const key = [foundPath, cfg.profile || 'default'].join('\n');
  const cached = gatewayProbeCache.get(key);
  return cached ? cached.value : null;
}

async function connectionHealth(params, request) {
  const resolved = diagnosticConfig(params);
  if (!resolved.ok) {
    return {
      ok: false, state: 'blocked', reasonCode: 'invalid-config', error: resolved.error,
      generatedAt: new Date().toISOString(), components: {}, suggestions: [],
    };
  }
  const cfg = resolved.cfg;
  const light = !!(params && params.light === true);
  const force = !!(params && params.refresh === true);
  const status = await getStatusWithCache(cfg, request, { refresh: force });
  const statusOk = status && status.ok === true;
  const modelStatus = Object.assign(modelCache.statusFor(cfg), {
    refreshing: modelsInFlight.has(modelCache.keyFor(cfg)),
  });
  const latestSync = latestSyncSummary();
  const drift = detectProviderDrift(cfg);
  const localFound = cfg.mode === 'local' ? findHermes(cfg) : null;
  const profilePath = cfg.mode === 'local' ? profileConfigPath(cfg.profile || 'default') : '';
  let profileExists = null;
  if (cfg.mode === 'local') {
    try { profileExists = fs.statSync(profilePath).isFile(); } catch { profileExists = false; }
  }
  const activeLock = (status && status.updateLock) || (cfg.mode === 'local' ? detectLocalUpdateLock() : null);

  let gateway;
  if (cfg.mode === 'http') {
    gateway = { state: statusOk ? 'running' : 'unknown', probed: statusOk, detail: statusOk ? 'HTTP API reachable' : '' };
  } else if (cfg.mode === 'local' && localFound && localFound.path && statusOk && !activeLock) {
    if (light) {
      const cached = cachedLocalGateway(localFound.path, cfg);
      gateway = cached ? Object.assign({}, cached) : { state: 'unknown', probed: false, detail: 'not probed' };
    } else {
      gateway = await probeLocalGateway(localFound.path, cfg, force);
    }
  } else {
    gateway = { state: 'unknown', probed: false, detail: activeLock ? 'update in progress' : 'not probed' };
  }

  const hermesState = cfg.mode === 'local'
    ? (localFound && localFound.path ? (statusOk ? 'healthy' : 'blocked') : 'blocked')
    : (statusOk ? 'healthy' : 'blocked');
  const updateLockState = activeLock && activeLock.active ? 'blocked' : 'healthy';
  const profileState = cfg.mode === 'local' ? (profileExists ? 'healthy' : 'blocked') : 'unknown';
  const gatewayState = gateway.state === 'running' ? 'healthy' : (gateway.state === 'stopped' ? 'blocked' : (gateway.state === 'unknown' ? 'unknown' : 'degraded'));
  const cacheState = modelStatus.fresh ? 'healthy'
    : (modelStatus.hasCache ? 'degraded' : (modelStatus.lastError ? 'blocked' : 'unknown'));

  const providerSync = {
    state: drift.state || 'unknown',
    checked: drift.checked === true,
    providerId: drift.providerId || (latestSync && latestSync.providerId) || '',
    scope: drift.scope || (latestSync && latestSync.scope) || '',
    lastSync: latestSync || null,
  };
  if (drift.auto !== undefined) providerSync.auto = drift.auto;
  if (drift.autoSource) providerSync.autoSource = drift.autoSource;
  if (drift.hermesProvider) providerSync.hermesProvider = drift.hermesProvider;
  if (drift.reason) providerSync.reason = drift.reason;
  if (drift.error) providerSync.error = drift.error;
  if (drift.drift) providerSync.drift = drift.drift;
  if (cfg.mode === 'local' && providerSync.state === 'healthy' && latestSync && latestSync.ok === false) {
    providerSync.state = 'degraded';
    providerSync.error = latestSync.error || 'sync-failed';
  }

  const components = {
    hermes: {
      state: hermesState,
      found: cfg.mode === 'local' ? !!(localFound && localFound.path) : null,
      source: cfg.mode === 'local' && localFound ? localFound.source : cfg.mode,
      error: statusOk ? null : (status.error || null),
      errorCode: statusOk ? null : (status.errorCode || null),
      failureCount: status && Number.isInteger(status.failureCount) ? status.failureCount : 0,
      lastSuccessAt: status && status.lastSuccessAt ? status.lastSuccessAt : null,
      nextRetryAt: status && status.nextRetryAt ? status.nextRetryAt : null,
    },
    profile: { state: profileState, exists: profileExists, profile: cfg.mode === 'local' ? (cfg.profile || 'default') : (cfg.sshProfile || '') },
    gateway: {
      state: gatewayState,
      probeState: gateway.state,
      probed: gateway.probed === true,
      ms: gateway.ms || 0,
      detail: gateway.detail || '',
      error: gateway.error || null,
    },
    modelCache: {
      state: cacheState,
      source: modelStatus.source,
      hasCache: modelStatus.hasCache === true,
      fresh: modelStatus.fresh === true,
      stale: modelStatus.stale === true,
      modelCount: modelStatus.modelCount || 0,
      lastSuccessAt: modelStatus.lastSuccessAt || null,
      nextRefreshAt: modelStatus.nextRefreshAt || null,
      lastError: modelStatus.lastError || null,
      refreshing: modelStatus.refreshing === true,
    },
    providerSync,
    updateLock: {
      state: updateLockState,
      active: !!(activeLock && activeLock.active),
      pid: activeLock && activeLock.pid ? activeLock.pid : undefined,
      source: activeLock && activeLock.source ? activeLock.source : '',
    },
  };

  let state = 'healthy';
  let reasonCode = 'all-good';
  if (components.updateLock.active || status.errorCode === 'hermes-update-in-progress') {
    state = 'blocked';
    reasonCode = 'update-in-progress';
  } else if (cfg.mode === 'local' && localFound && !localFound.path) {
    state = 'blocked';
    reasonCode = 'hermes-not-found';
  } else if (cfg.mode === 'local' && profileExists === false) {
    state = 'blocked';
    reasonCode = 'profile-missing';
  } else if (!statusOk) {
    state = 'blocked';
    reasonCode = status.errorCode || 'status-failed';
  } else if (components.gateway.state === 'blocked') {
    state = 'blocked';
    reasonCode = 'gateway-stopped';
  } else if (!modelStatus.hasCache) {
    state = 'degraded';
    reasonCode = modelStatus.lastError ? 'model-cache-error' : 'model-cache-empty';
  } else if (!modelStatus.fresh) {
    state = 'degraded';
    reasonCode = modelStatus.lastError ? 'model-cache-error' : 'model-cache-stale';
  } else if (providerSync.state === 'drift') {
    state = 'degraded';
    reasonCode = 'provider-drift';
  } else if (providerSync.state === 'degraded' || (latestSync && latestSync.ok === false)) {
    state = 'degraded';
    reasonCode = 'sync-failed';
  }

  const statusNext = status && status.cache && typeof status.cache.nextRefreshAt === 'number' ? status.cache.nextRefreshAt : null;
  const refreshCandidates = [statusNext, modelStatus.nextRefreshAt].filter((n) => typeof n === 'number' && n > 0);
  const nextRefreshAt = refreshCandidates.length ? Math.min.apply(null, refreshCandidates) : null;
  const lastSuccessCandidates = [
    status && status.lastSuccessAt ? status.lastSuccessAt : null,
    status && status.cache && typeof status.cache.lastSuccessAt === 'number' ? status.cache.lastSuccessAt : null,
    modelStatus.lastSuccessAt || null,
  ].filter((n) => typeof n === 'number' && n > 0);
  const lastSuccessAt = lastSuccessCandidates.length ? Math.max.apply(null, lastSuccessCandidates) : null;
  const lastError = statusOk
    ? (components.updateLock.active ? 'hermes-update-in-progress'
      : (modelStatus.lastError || (providerSync.state === 'drift' ? 'provider-drift'
        : (providerSync.state === 'degraded' ? (providerSync.error || 'sync-failed') : null))))
    : (status.errorCode || status.error || 'status-failed');
  const hostLabel = resolveHostLabel(cfg);
  const targetLabel = resolveTargetLabel(cfg, hostLabel);

  const actions = [];
  const addAction = (code) => { if (!actions.includes(code)) actions.push(code); };
  if (cfg.mode === 'local' && (providerSync.state === 'drift' || providerSync.state === 'degraded' || reasonCode === 'sync-failed')) {
    addAction('sync-provider');
  }
  if (reasonCode === 'model-cache-empty' || reasonCode === 'model-cache-stale' || reasonCode === 'model-cache-error'
    || components.modelCache.state === 'blocked' || components.modelCache.state === 'degraded') {
    addAction('refresh-models');
  }
  if (cfg.mode === 'local' && (reasonCode === 'hermes-not-found' || reasonCode === 'profile-missing')) {
    addAction('detect-setup');
  }
  if (state !== 'healthy') addAction('run-diagnostics');

  const statusCacheMeta = status && status.cache ? status.cache : null;
  const updatedAt = Date.now();
  const health = {
    ok: true,
    state,
    reasonCode,
    mode: cfg.mode,
    hostLabel,
    targetLabel,
    generatedAt: new Date().toISOString(),
    status: {
      ok: statusOk,
      mode: status.mode,
      target: status.target,
      output: status.output,
      error: status.error || null,
      errorCode: status.errorCode || null,
      timings: status.timings || null,
      cache: statusCacheMeta,
      failureCount: status && Number.isInteger(status.failureCount) ? status.failureCount : 0,
      lastSuccessAt: status && status.lastSuccessAt ? status.lastSuccessAt : null,
      nextRetryAt: status && status.nextRetryAt ? status.nextRetryAt : null,
      lastSuccess: status && status.lastSuccess ? status.lastSuccess : null,
    },
    components,
    actions,
    timings: status.timings || null,
    failureCount: status && Number.isInteger(status.failureCount) ? status.failureCount : 0,
    lastAttemptAt: statusCacheMeta && typeof statusCacheMeta.storedAt === 'number' ? statusCacheMeta.storedAt : null,
    lastSuccessAt,
    nextRefreshAt,
    nextRetryAt: status && status.nextRetryAt ? status.nextRetryAt : null,
    lastSuccess: status && status.lastSuccess ? status.lastSuccess : null,
    lastError: lastError || null,
    updatedAt,
  };
  try {
    const recorded = healthHistory.recordHealth({
      at: updatedAt,
      state,
      reasonCode,
      mode: cfg.mode,
      targetLabel,
      failureCount: health.failureCount,
      lastSuccessAt,
      lastError: lastError || '',
      components: {
        hermes: components.hermes.state,
        profile: components.profile.state,
        gateway: components.gateway.state,
        modelCache: components.modelCache.state,
        providerSync: components.providerSync.state,
        updateLock: components.updateLock.state,
      },
      driftKinds: providerSync.drift && Array.isArray(providerSync.drift.kinds) ? providerSync.drift.kinds : [],
    });
    health.history = recorded.summary;
  } catch {
    health.history = null;
  }
  return health;
}

async function testConfig(params, request) {
  const operationId = createOperationId('test');
  const resolved = diagnosticConfig(params);
  if (!resolved.ok) {
    const result = { ok: false, error: resolved.error, checks: [], operationId };
    result.structuredError = toStructuredError(resolved.error, resolved.error, { operationId });
    result.suggestions = buildSuggestions(result);
    return result;
  }
  const cfg = resolved.cfg;
  let probe;
  try {
    if (cfg.mode === 'ssh') probe = await probeSsh(cfg);
    else if (cfg.mode === 'http') probe = await probeHttp(cfg, request);
    else probe = await probeLocal(cfg);
  } catch (e) {
    probe = { ok: false, error: safeErrorMessage(e, 200), checks: [] };
  }
  const checks = Array.isArray(probe.checks) ? probe.checks.slice() : [];
  if (probe.ok) {
    try {
      const models = await listModels(cfg, request);
      const count = Array.isArray(models) ? models.length : 0;
      checks.push({
        id: 'modelDiscovery', ok: count > 0, value: count + ' models',
        error: count > 0 ? undefined : 'no-models-discovered',
      });
    } catch (e) {
      checks.push({ id: 'modelDiscovery', ok: false, error: short((e && e.message) || e, 200) });
    }
  }
  const safeChecks = checks.map(sanitizeCheck);
  const ok = !!probe.ok && safeChecks.every((c) => c.ok);
  const firstFail = safeChecks.find((c) => !c.ok) || {};
  const result = { ok, mode: cfg.mode, target: probe.target || '', checks: safeChecks, operationId };
  if (probe.timings) result.timings = probe.timings;
  if (probe.updateLock) result.updateLock = probe.updateLock;
  if (!ok) {
    result.error = firstFail.error || probe.error || 'probe-failed';
    result.structuredError = toStructuredError(result.error, firstFail.message || result.error, { operationId });
    result.suggestions = buildSuggestions(result);
  }
  return result;
}

function pluginVersion() {
  try {
    const raw = fs.readFileSync(path.join(__dirname, '..', 'ghost.json'), 'utf8');
    const data = JSON.parse(raw);
    return typeof data.version === 'string' ? data.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

function diagnosticConfig(params) {
  const base = readConfig();
  if (!params || !params.config || typeof params.config !== 'object') return { ok: true, cfg: base };
  const checked = validateConfig(Object.assign({}, base, params.config));
  if (!checked.ok) return { ok: false, error: checked.error };
  return { ok: true, cfg: checked.config };
}

function modelCacheStatus(params) {
  const resolved = diagnosticConfig(params);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  return Object.assign({ ok: true }, modelCache.statusFor(resolved.cfg));
}

async function refreshModelCatalogNow(params, request) {
  const resolved = diagnosticConfig(params);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  const cfg = resolved.cfg;
  if (cfg.mode === 'http' && insecureHttpBlocked(cfg)) return { ok: false, error: 'insecure-http-unconfirmed', status: modelCache.statusFor(cfg) };
  if (cfg.mode === 'ssh' && !cfg.sshHost) return { ok: false, error: 'invalid-sshHost', status: modelCache.statusFor(cfg) };
  const token = cfg.mode === 'http' ? httpModelToken(request) : '';
  if (cfg.mode === 'http' && !token) return { ok: false, error: 'missing-token', status: modelCache.statusFor(cfg) };
  const models = await refreshModels(cfg, token, { background: false });
  const entry = modelCache.getEntry(cfg);
  const status = Object.assign(modelCache.statusFor(cfg), {
    refreshing: modelsInFlight.has(modelCache.keyFor(cfg)),
  });
  if (entry && entry.lastError) {
    return { ok: false, error: entry.lastError, models: entry.models || models || [], status };
  }
  if (!models || !models.length) return { ok: false, error: 'no-models-discovered', models: [], status };
  return { ok: true, models, status };
}


function latestSyncSummary() {
  try {
    const entries = syncHistory.listHistory();
    const latest = Array.isArray(entries) && entries.length ? entries[0] : null;
    if (!latest) return null;
    const out = {
      ok: latest.ok === true,
      providerId: latest.providerId || '',
      scope: latest.scope || '',
      changed: latest.changed === true,
      error: latest.ok === true ? '' : (latest.error || ''),
    };
    if (latest.operationId) out.operationId = latest.operationId;
    if (typeof latest.at === 'number' && Number.isFinite(latest.at)) out.at = latest.at;
    return out;
  } catch {
    return null;
  }
}

async function runDiagnostics(params, request) {
  const generatedAt = new Date().toISOString();
  const version = pluginVersion();
  const operationId = createOperationId('diag');
  const relatedSync = latestSyncSummary();
  const relatedSyncId = relatedSync && relatedSync.operationId ? relatedSync.operationId : '';
  const resolved = diagnosticConfig(params);
  if (!resolved.ok) {
    const result = {
      ok: false, error: resolved.error, checks: [], generatedAt, pluginVersion: version,
      operationId,
    };
    if (relatedSync) result.relatedSync = relatedSync;
    if (relatedSyncId) result.relatedSyncId = relatedSyncId;
    result.structuredError = toStructuredError(resolved.error, resolved.error, { operationId });
    result.suggestions = buildSuggestions(result);
    result.report = buildDiagnosticsReport(readConfig(), result);
    try {
      diagnosticsHistory.record({
        at: Date.now(), ok: false, mode: result.mode || '', target: result.target || '',
        pluginVersion: version, issueCount: result.suggestions.length,
        suggestionCount: result.suggestions.length, error: result.error, report: result.report,
        operationId, relatedSyncId, relatedSync,
      });
    } catch { /* history never breaks diagnostics */ }
    return result;
  }
  const cfg = resolved.cfg;
  let probe;
  if (cfg.mode === 'ssh') probe = await probeSsh(cfg);
  else if (cfg.mode === 'http') probe = await probeHttp(cfg, request);
  else probe = await probeLocal(cfg);
  const checks = Array.isArray(probe.checks) ? probe.checks.slice() : [];
  const target = probe.target || '';

  if (cfg.mode === 'local') {
    const pf = profileConfigPath(cfg.profile || 'default');
    try {
      const st = fs.statSync(pf);
      if (!st.isFile()) checks.push({ id: 'profileConfig', ok: false, value: pf, error: 'profile-config-not-file' });
      else {
        try {
          fs.accessSync(pf, fs.constants.R_OK | fs.constants.W_OK);
          checks.push({ id: 'profileConfig', ok: true, value: pf, error: undefined });
        } catch {
          checks.push({ id: 'profileConfig', ok: false, value: pf, error: 'profile-config-not-writable' });
        }
      }
    } catch {
      checks.push({ id: 'profileConfig', ok: false, value: pf, error: 'profile-config-not-found' });
    }
  }

  const resolvedProvider = resolveEffectiveProvider(undefined, cfg);
  const providerSkipped = !!(resolvedProvider.ok && resolvedProvider.skipped);
  const providerId = resolvedProvider.ok ? resolvedProvider.providerId : String(cfg.cindyProviderId || '').trim();
  if (providerSkipped) {
    checks.push({ id: 'cindyProvider', ok: true, value: 'skipped (no Cindy provider configured)' });
    checks.push({ id: 'sync', ok: true, value: 'skipped (no Cindy provider configured)' });
  } else {
    let lookup = null;
    if (resolvedProvider.ok) {
      try { lookup = readCindyProviderBaseUrl(providerId); }
      catch (e) { lookup = { ok: false, error: 'cindy-provider-read-failed', message: safeErrorMessage(e) }; }
    } else {
      lookup = { ok: false, error: resolvedProvider.error || 'provider-not-found', message: resolvedProvider.message };
    }
    if (lookup && lookup.ok && lookup.baseUrl) {
      const count = Array.isArray(lookup.models) ? lookup.models.length : 0;
      checks.push({ id: 'cindyProvider', ok: true, value: providerId + ' · ' + lookup.baseUrl + ' · ' + count + ' models' });
    } else {
      checks.push({
        id: 'cindyProvider', ok: false, error: (lookup && lookup.error) || 'provider-not-found',
        message: lookup && lookup.message ? redactSensitiveText(lookup.message) : undefined,
      });
    }

    try {
      const sync = await syncPreview({ providerId: resolvedProvider.ok ? providerId : '', syncScope: cfg.syncScope || 'url' });
      if (sync && sync.ok) {
        checks.push({
          id: 'sync', ok: true,
          value: 'scope=' + sync.scope + ' changed=' + (sync.changed ? 'yes' : 'no') + ' changes=' + ((sync.changes || []).length),
        });
      } else {
        checks.push({ id: 'sync', ok: false, error: (sync && sync.error) || 'sync-preview-failed' });
      }
    } catch (e) {
      checks.push({ id: 'sync', ok: false, error: short((e && e.message) || e, 200) });
    }
  }

  try {
    const models = await listModels(cfg, request);
    const modelCount = Array.isArray(models) ? models.length : 0;
    checks.push({
      id: 'modelDiscovery', ok: modelCount > 0, value: modelCount + ' models',
      error: modelCount > 0 ? undefined : 'no-models-discovered',
    });
  } catch (e) {
    checks.push({ id: 'modelDiscovery', ok: false, error: short((e && e.message) || e, 200) });
  }

  checks.push({ id: 'mcp', ok: true, value: 'dedupe + max 16 session MCP servers' });

  const safeChecks = checks.map(sanitizeCheck);
  const ok = safeChecks.every((c) => c.ok);
  const result = {
    ok,
    mode: cfg.mode,
    target,
    generatedAt,
    pluginVersion: version,
    operationId,
    provider: {
      id: providerId,
      auto: !!resolvedProvider.auto,
      autoSource: resolvedProvider.autoSource || '',
      hermesProvider: resolvedProvider.hermesProvider || '',
    },
    checks: safeChecks,
    remoteWorkspace: probe.remoteWorkspace,
    error: ok ? undefined : redactSensitiveText((safeChecks.find((c) => !c.ok) || {}).error || probe.error || 'diagnostics-failed'),
  };
  if (probe.capabilitiesSummary) result.capabilitiesSummary = probe.capabilitiesSummary;
  if (probe.timings) result.timings = probe.timings;
  if (probe.updateLock) result.updateLock = probe.updateLock;
  result.modelCache = Object.assign(modelCache.statusFor(cfg), {
    refreshing: modelsInFlight.has(modelCache.keyFor(cfg)),
  });
  const statusSnapshot = statusCacheSnapshot(cfg, request);
  if (statusSnapshot) result.statusCache = statusSnapshot;
  const providerDrift = cfg.mode === 'local' ? detectProviderDrift(cfg) : null;
  if (providerDrift && providerDrift.state === 'drift' && providerDrift.drift) {
    result.providerDrift = {
      state: 'drift',
      kinds: providerDrift.drift.kinds,
      baseUrlChanged: providerDrift.drift.baseUrlChanged,
      models: providerDrift.drift.models,
      defaultModelChanged: providerDrift.drift.defaultModelChanged,
    };
  }
  const healthEntries = healthHistory.list();
  if (healthEntries.length) {
    result.healthHistory = Object.assign(healthHistory.summary(healthEntries), { recent: healthEntries.slice(0, 5) });
  }
  if (relatedSync) result.relatedSync = relatedSync;
  if (relatedSyncId) result.relatedSyncId = relatedSyncId;
  if (!ok) result.structuredError = toStructuredError(result.error, result.error, { operationId });
  result.suggestions = buildSuggestions(result);
  result.report = buildDiagnosticsReport(cfg, result);
  try {
    diagnosticsHistory.record({
      at: Date.now(), ok, mode: result.mode, target: result.target || '',
      pluginVersion: version, issueCount: safeChecks.filter((c) => !c.ok).length,
      suggestionCount: result.suggestions.length, error: result.error || '', report: result.report,
      operationId, relatedSyncId, relatedSync,
    });
  } catch { /* history never breaks diagnostics */ }
  return result;
}

function diagnosticsHistoryResult() {
  return { ok: true, entries: diagnosticsHistory.list() };
}

function cleanup() {
  closeBridge();
}

scheduleModelRefresh(readConfig());

process.on('exit', () => { clearModelRefreshTimer(); removeRuntimeFile(); });
process.on('SIGTERM', () => { cleanup(); process.exit(0); });
process.on('SIGINT', () => { cleanup(); process.exit(0); });

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let req;
  try { req = JSON.parse(line); } catch { return reply({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
  const id = req && req.id;
  const params = (req && req.params) || {};
  const fail = (code, message) => reply({ jsonrpc: '2.0', id, error: { code, message } });
  if (req.method === 'status') {
    const cfg = readConfig();
    scheduleModelRefresh(cfg);
    getStatusWithCache(cfg, req, params).then((result) => {
      const hostLabel = resolveHostLabel(cfg);
      const targetLabel = resolveTargetLabel(cfg, hostLabel);
      reply({
        jsonrpc: '2.0', id,
        result: Object.assign({}, result, {
          hostLabel,
          targetLabel,
          modelCache: Object.assign(modelCache.statusFor(cfg), {
            refreshing: modelsInFlight.has(modelCache.keyFor(cfg)),
          }),
        }),
      });
    }, (e) => fail(-32000, safeErrorMessage(e, 300)));
    return;
  }
  if (req.method === 'models') {
    const cfg = readConfig();
    listModels(cfg, req).then((result) => {
      scheduleModelRefresh(readConfig());
      reply({ jsonrpc: '2.0', id, result });
    }, (e) => fail(-32000, safeErrorMessage(e, 300)));
    return;
  }
  if (req.method === 'modelCacheStatus') {
    const status = modelCacheStatus(params);
    if (status.ok) {
      const cfg = readConfig();
      status.refreshing = modelsInFlight.has(modelCache.keyFor(cfg));
    }
    reply({ jsonrpc: '2.0', id, result: status });
    return;
  }
  if (req.method === 'refreshModelCatalog') {
    refreshModelCatalogNow(params, req).then((result) => reply({ jsonrpc: '2.0', id, result }),
      (e) => reply({ jsonrpc: '2.0', id, result: errorResult('worker-failed', e) }));
    return;
  }
  if (req.method === 'listCindyProviders') {
    try {
      const configOverride = applyProfileOverride(readConfig(), params);
      if (!configOverride.ok) {
        reply({ jsonrpc: '2.0', id, result: { ok: false, error: configOverride.error } });
        return;
      }
      reply({ jsonrpc: '2.0', id, result: listCindyProviders(configOverride.cfg) });
    } catch (e) {
      reply({ jsonrpc: '2.0', id, result: errorResult('cindy-provider-read-failed', e) });
    }
    return;
  }
  if (req.method === 'listProfiles') {
    reply({ jsonrpc: '2.0', id, result: listProfilesResult() });
    return;
  }
  if (req.method === 'probeEnvironment') {
    probeEnvironment(params, req).then((result) => reply({ jsonrpc: '2.0', id, result }),
      (e) => reply({ jsonrpc: '2.0', id, result: errorResult('worker-failed', e, { checks: [] }) }));
    return;
  }
  if (req.method === 'discoverSetup') {
    discoverSetup(params).then((result) => reply({ jsonrpc: '2.0', id, result }),
      (e) => reply({ jsonrpc: '2.0', id, result: errorResult('worker-failed', e) }));
    return;
  }
  if (req.method === 'testConfig') {
    testConfig(params, req).then((result) => reply({ jsonrpc: '2.0', id, result }),
      (e) => reply({ jsonrpc: '2.0', id, result: errorResult('worker-failed', e) }));
    return;
  }
  if (req.method === 'connectionHealth') {
    connectionHealth(params, req).then((result) => reply({ jsonrpc: '2.0', id, result }),
      (e) => reply({ jsonrpc: '2.0', id, result: errorResult('worker-failed', e) }));
    return;
  }
  if (req.method === 'runDiagnostics') {
    runDiagnostics(params, req).then((result) => reply({ jsonrpc: '2.0', id, result }),
      (e) => reply({ jsonrpc: '2.0', id, result: errorResult('worker-failed', e, { checks: [] }) }));
    return;
  }
  if (req.method === 'getConfig') {
    reply({ jsonrpc: '2.0', id, result: readConfig() });
    return;
  }
  if (req.method === 'exportConfig') {
    reply({ jsonrpc: '2.0', id, result: exportConnectionConfig(params) });
    return;
  }
  if (req.method === 'exportSupportBundle') {
    reply({ jsonrpc: '2.0', id, result: exportSupportBundleResult(params) });
    return;
  }
  if (req.method === 'previewImportConfig') {
    reply({ jsonrpc: '2.0', id, result: previewImportedConfig(params) });
    return;
  }
  if (req.method === 'setConfig') {
    setConfig(params).then((result) => reply({ jsonrpc: '2.0', id, result }),
      (e) => fail(-32000, safeErrorMessage(e, 300)));
    return;
  }
  if (req.method === 'http/configure') {
    configureBridge(params, req).then((result) => {
      scheduleModelRefresh(readConfig());
      reply({ jsonrpc: '2.0', id, result });
    }, (e) => fail(-32000, safeErrorMessage(e, 300)));
    return;
  }
  if (req.method === 'syncProvider') {
    syncProvider(params).then((result) => reply({ jsonrpc: '2.0', id, result }),
      (e) => reply({ jsonrpc: '2.0', id, result: errorResult('worker-failed', e) }));
    return;
  }
  if (req.method === 'syncPreview') {
    syncPreview(params).then((result) => reply({ jsonrpc: '2.0', id, result }),
      (e) => reply({ jsonrpc: '2.0', id, result: errorResult('worker-failed', e) }));
    return;
  }
  if (req.method === 'syncFromCindy') {
    syncFromCindy().then((result) => reply({ jsonrpc: '2.0', id, result }),
      (e) => reply({ jsonrpc: '2.0', id, result: errorResult('worker-failed', e) }));
    return;
  }
  if (req.method === 'syncHistory') {
    reply({ jsonrpc: '2.0', id, result: { ok: true, entries: syncHistory.listHistory() } });
    return;
  }
  if (req.method === 'clearSyncHistory') {
    reply({ jsonrpc: '2.0', id, result: syncHistory.clearHistory() });
    return;
  }
  if (req.method === 'diagnosticsHistory') {
    reply({ jsonrpc: '2.0', id, result: diagnosticsHistoryResult() });
    return;
  }
  if (req.method === 'clearDiagnosticsHistory') {
    reply({ jsonrpc: '2.0', id, result: diagnosticsHistory.clear() });
    return;
  }
  if (req.method === 'healthHistory') {
    const entries = healthHistory.list();
    reply({ jsonrpc: '2.0', id, result: { ok: true, entries, summary: healthHistory.summary(entries) } });
    return;
  }
  if (req.method === 'clearHealthHistory') {
    reply({ jsonrpc: '2.0', id, result: healthHistory.clear() });
    return;
  }
  if (req.method === 'listBackups') {
    reply({ jsonrpc: '2.0', id, result: listProfileBackups(params) });
    return;
  }
  if (req.method === 'previewRestoreBackup') {
    try {
      reply({ jsonrpc: '2.0', id, result: previewProfileBackup(params) });
    } catch (e) {
      reply({ jsonrpc: '2.0', id, result: errorResult('worker-failed', e) });
    }
    return;
  }
  if (req.method === 'restoreBackup') {
    restoreProfileBackup(params).then((result) => reply({ jsonrpc: '2.0', id, result }),
      (e) => reply({ jsonrpc: '2.0', id, result: errorResult('worker-failed', e) }));
    return;
  }
  fail(-32601, 'Method not found');
});
