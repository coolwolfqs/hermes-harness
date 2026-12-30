// Publish the Hermes engine's availability, modes and model list to Cindy.
// The logic page also relays configuration between the settings page and the Node worker,
// which stores it in a shared JSON file read by the standalone ACP entry.
function safeMessage(value) {
  return String(value == null ? '' : value)
    .replace(/Bearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/((?:api[_-]?key|token|secret|password|authorization)["'\s:=]+)([^\s"']+)/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)[^@\s/]+@/gi, '$1[REDACTED]@')
    .trim()
    .slice(0, 200);
}

function errorCode(value, fallback) {
  const code = typeof value === 'string' ? value.trim() : '';
  if (/^[a-z][a-z0-9-]{1,63}$/.test(code)) return code;
  const fb = typeof fallback === 'string' && /^[a-z][a-z0-9-]{1,63}$/.test(fallback) ? fallback : 'worker-failed';
  return fb;
}

let lastPublish = 0;
let syncInFlight = null;
let syncQueuedForce = null;
let bridgeInFlight = null;
let bridgeQueuedForce = null;
let publishInFlight = null;
let publishQueuedForce = null;
let syncTimer = null;
let lifecycleStopped = false;

const syncState = {
  lastAttemptAt: null,
  lastSuccessAt: null,
  failureCount: 0,
  lastError: null,
  nextCheckAt: null,
  lastResult: null,
};

function parseHostResult(res) {
  let data = res;
  if (res && Array.isArray(res.content)) {
    const text = res.content.find((c) => c && c.type === 'text' && typeof c.text === 'string');
    if (text) {
      try { data = JSON.parse(text.text); } catch { data = text.text; }
    }
  }
  return data;
}

function syncErrorMessage(result) {
  if (!result) return 'empty-result';
  return errorCode(result.error, 'sync-failed');
}

function syncView(result) {
  const out = Object.assign({}, result || {});
  out.ok = !!(result && result.ok);
  out.status = out.ok ? 'ok' : 'error';
  out.lastAttemptAt = syncState.lastAttemptAt;
  out.lastSuccessAt = syncState.lastSuccessAt;
  out.failureCount = syncState.failureCount;
  out.lastError = syncState.lastError;
  out.nextCheckAt = syncState.nextCheckAt;
  if (!out.ok && !out.error) out.error = syncState.lastError || 'sync-failed';
  return out;
}

async function performSync() {
  syncState.lastAttemptAt = Date.now();
  let result;
  try {
    const res = await cindy.node.request({ method: 'syncFromCindy', params: {} });
    if (!res || !res.ok) result = { ok: false, error: 'worker-failed', message: safeMessage(res && res.message) };
    else result = res.result || { ok: false, error: 'empty-result' };
  } catch (e) {
    result = { ok: false, error: 'sync-failed', message: safeMessage((e && e.message) || e) };
  }
  if (result && result.ok) {
    syncState.lastSuccessAt = Date.now();
    syncState.failureCount = 0;
    syncState.lastError = null;
  } else {
    syncState.failureCount += 1;
    syncState.lastError = syncErrorMessage(result);
  }
  syncState.lastResult = result;
  return syncView(result);
}

// Sync the non-secret provider endpoint from Cindy's provider configuration into
// the Hermes profile config (base_url only). The Node worker reads Cindy's local
// custom_providers table read-only and updates the Hermes profile config.yaml;
// Hermes keeps its own .env credentials.
function syncProviderFromCindy(force) {
  if (syncInFlight) {
    if (force && !syncQueuedForce) {
      const first = syncInFlight;
      syncQueuedForce = first.catch(() => {}).then(() => {
        syncQueuedForce = null;
        return syncProviderFromCindy(true);
      });
    }
    return syncQueuedForce || syncInFlight;
  }
  const run = performSync().finally(() => {
    if (syncInFlight === run) syncInFlight = null;
    if (!lifecycleStopped) scheduleNextSync();
  });
  syncInFlight = run;
  return run;
}

function syncBridge(force) {
  if (bridgeInFlight) {
    if (force && !bridgeQueuedForce) {
      const first = bridgeInFlight;
      bridgeQueuedForce = first.catch(() => {}).then(() => {
        bridgeQueuedForce = null;
        return syncBridge(true);
      });
    }
    return bridgeQueuedForce || bridgeInFlight;
  }
  const run = (async () => {
    try {
      return await cindy.node.request({ method: 'http/configure', params: {}, timeoutMs: 20000 });
    } catch (e) {
      return { ok: false, error: 'worker-failed', message: safeMessage((e && e.message) || e) };
    }
  })().finally(() => {
    if (bridgeInFlight === run) bridgeInFlight = null;
  });
  bridgeInFlight = run;
  return run;
}

function publishHarness(force, prefetchedStatus) {
  if (publishInFlight) {
    if (force && !publishQueuedForce) {
      const first = publishInFlight;
      publishQueuedForce = first.catch(() => {}).then(() => {
        publishQueuedForce = null;
        return publishHarness(true);
      });
    }
    return publishQueuedForce || publishInFlight;
  }
  const run = doPublish(force, prefetchedStatus).finally(() => {
    if (publishInFlight === run) publishInFlight = null;
  });
  publishInFlight = run;
  return run;
}

function decoratePublishedModels(models, st) {
  if (!Array.isArray(models) || !models.length) return models;
  const label = String((st && (st.targetLabel || st.hostLabel || st.target)) || '').trim().slice(0, 120);
  if (!label) return models;
  return models.map((m) => {
    if (!m || typeof m !== 'object') return m;
    const out = Object.assign({}, m);
    const existingGroup = typeof out.group === 'string' ? out.group.trim() : '';
    if (!existingGroup) out.group = label;
    else if (!existingGroup.includes(label)) out.group = (label + ' · ' + existingGroup).slice(0, 200);
    const existingDesc = typeof out.description === 'string' ? out.description.trim() : '';
    if (!existingDesc) out.description = label;
    else if (!existingDesc.includes(label)) out.description = (label + ' · ' + existingDesc).slice(0, 200);
    return out;
  });
}

async function doPublish(force, prefetchedStatus) {
  if (!force && Date.now() - lastPublish < 10 * 60 * 1000) return { skipped: true };
  lastPublish = Date.now();
  const providerSync = await syncProviderFromCindy(false);
  await syncBridge(false);
  const entry = { id: 'hermes' };
  const status = prefetchedStatus || await cindy.node.request({ method: 'status', params: {} });
  const st = status.ok ? status.result : { ok: false, error: status.message };
  if (!st || !st.ok) {
    Object.assign(entry, { available: false, reason: 'hermes-unavailable', message: String((st && st.error) || 'hermes check failed').slice(0, 200) });
  } else {
    entry.available = true;
    if (st.mode === 'local' || st.mode === 'ssh') entry.remoteWorkspace = true;
    entry.modes = st.mode === 'http' ? ['default'] : ['default', 'acceptEdits'];
    entry.defaultMode = 'default';
    const v = /v(\d+\.\d+\.\d+)/.exec(st.output || '');
    if (v) entry.version = v[1];
    const models = await cindy.node.request({ method: 'models', params: {} });
    if (models.ok && Array.isArray(models.result) && models.result.length) {
      entry.models = decoratePublishedModels(models.result, st);
    }
  }
  let modelCache = null;
  try {
    const cacheRes = await cindy.node.request({ method: 'modelCacheStatus', params: {} });
    if (cacheRes && cacheRes.ok) modelCache = cacheRes.result;
  } catch { /* optional status metadata */ }
  const res = await fetch('/harnesses', { method: 'PUT', body: JSON.stringify({ harnesses: [entry] }) });
  const out = {
    http: res.status,
    available: entry.available,
    models: entry.models ? entry.models.length : 0,
    error: res.ok ? undefined : await res.text(),
    sync: providerSync,
    modelCache,
  };
  if (!entry.available && entry.message) out.message = entry.message;
  return out;
}

function syncDelayMs() {
  if (!syncState.failureCount) return 60 * 1000;
  return Math.min(30 * 60 * 1000, 60 * 1000 * Math.pow(2, Math.min(syncState.failureCount, 5)));
}

function summarizeHealthForTool(health) {
  if (!health || typeof health !== 'object') return null;
  const out = {
    state: health.state || 'unknown',
    reasonCode: health.reasonCode || '',
    mode: health.mode || '',
    hostLabel: health.hostLabel || '',
    targetLabel: health.targetLabel || '',
    generatedAt: health.generatedAt || '',
    failureCount: Number.isInteger(health.failureCount) ? health.failureCount : 0,
    lastAttemptAt: typeof health.lastAttemptAt === 'number' ? health.lastAttemptAt : null,
    lastSuccessAt: typeof health.lastSuccessAt === 'number' ? health.lastSuccessAt : null,
    nextRefreshAt: typeof health.nextRefreshAt === 'number' ? health.nextRefreshAt : null,
    nextRetryAt: typeof health.nextRetryAt === 'number' ? health.nextRetryAt : null,
    lastError: health.lastError || null,
    actions: Array.isArray(health.actions) ? health.actions.filter((a) => typeof a === 'string') : [],
    components: {},
  };
  const c = health.components && typeof health.components === 'object' ? health.components : {};
  const pick = (source, keys) => {
    const result = {};
    for (const key of keys) {
      if (source && source[key] !== undefined && source[key] !== null) result[key] = source[key];
    }
    return result;
  };
  if (c.hermes) out.components.hermes = pick(c.hermes, ['state', 'found', 'source', 'error', 'errorCode', 'failureCount', 'lastSuccessAt', 'nextRetryAt']);
  if (c.profile) out.components.profile = pick(c.profile, ['state', 'exists', 'profile']);
  if (c.gateway) out.components.gateway = pick(c.gateway, ['state', 'probeState', 'probed', 'ms', 'detail', 'error']);
  if (c.modelCache) out.components.modelCache = pick(c.modelCache, ['state', 'source', 'hasCache', 'fresh', 'stale', 'modelCount', 'lastSuccessAt', 'nextRefreshAt', 'lastError', 'refreshing']);
  if (c.providerSync) {
    const ps = pick(c.providerSync, ['state', 'checked', 'providerId', 'scope', 'auto', 'autoSource', 'hermesProvider', 'reason', 'error']);
    if (c.providerSync.drift && typeof c.providerSync.drift === 'object') {
      const d = c.providerSync.drift;
      ps.drift = pick(d, ['changed', 'kinds', 'baseUrlChanged', 'models', 'defaultModelChanged']);
    }
    if (c.providerSync.lastSync && typeof c.providerSync.lastSync === 'object') {
      ps.lastSync = pick(c.providerSync.lastSync, ['ok', 'at', 'providerId', 'scope', 'error', 'changed']);
    }
    out.components.providerSync = ps;
  }
  if (c.updateLock) out.components.updateLock = pick(c.updateLock, ['state', 'active', 'pid', 'source']);
  if (health.lastSuccess && typeof health.lastSuccess === 'object') {
    out.lastSuccess = pick(health.lastSuccess, ['at', 'version', 'target', 'timings']);
  }
  if (health.history && typeof health.history === 'object') {
    out.history = pick(health.history, ['count', 'lastChangeAt', 'lastState', 'lastReasonCode', 'lastFailureCount', 'blockedCount', 'degradedCount', 'unhealthyCount']);
  }
  return out;
}

function pickDefined(source, keys) {
  const result = {};
  if (!source || typeof source !== 'object') return result;
  for (const key of keys) {
    if (source[key] !== undefined && source[key] !== null) result[key] = source[key];
  }
  return result;
}

function summarizeStatusForTool(statusResult, publish, providerSync, healthSummary) {
  const st = statusResult && typeof statusResult === 'object' ? statusResult : {};
  const versionMatch = /v(\d+\.\d+\.\d+)/.exec(typeof st.output === 'string' ? st.output : '');
  const out = {
    ok: st.ok === true,
    mode: typeof st.mode === 'string' ? st.mode : '',
    target: typeof st.target === 'string' ? st.target : '',
    version: versionMatch ? versionMatch[1] : (typeof st.version === 'string' ? st.version : ''),
  };
  if (typeof st.hostLabel === 'string' && st.hostLabel) out.hostLabel = st.hostLabel;
  if (typeof st.targetLabel === 'string' && st.targetLabel) out.targetLabel = st.targetLabel;
  if (!out.ok) {
    if (st.error) out.error = safeMessage(st.error);
    if (st.errorCode) out.errorCode = errorCode(st.errorCode);
  }
  if (st.cache && typeof st.cache === 'object') {
    out.cache = pickDefined(st.cache, ['hit', 'source', 'ageMs', 'ttlMs', 'stale', 'refreshing', 'storedAt', 'nextRefreshAt', 'nextRetryAt']);
  }
  const rawModelCache = (st.modelCache && typeof st.modelCache === 'object')
    ? st.modelCache
    : (publish && publish.modelCache && typeof publish.modelCache === 'object' ? publish.modelCache : null);
  if (rawModelCache) {
    out.modelCache = pickDefined(rawModelCache, ['source', 'hasCache', 'fresh', 'stale', 'modelCount', 'lastSuccessAt', 'nextRefreshAt', 'lastError', 'refreshing']);
  }
  if (providerSync && typeof providerSync === 'object') {
    out.sync = pickDefined(providerSync, ['ok', 'status', 'skipped', 'changed', 'reason', 'error', 'providerId', 'scope', 'auto', 'autoSource', 'hermesProvider', 'operationId', 'lastAttemptAt', 'lastSuccessAt', 'failureCount', 'lastError', 'nextCheckAt']);
  }
  if (publish && typeof publish === 'object') {
    const pub = pickDefined(publish, ['http', 'available', 'models', 'error', 'message', 'skipped']);
    if (typeof pub.error === 'string') pub.error = safeMessage(pub.error);
    if (typeof pub.message === 'string') pub.message = safeMessage(pub.message);
    out.publish = pub;
  }
  if (healthSummary) out.health = healthSummary;
  return out;
}

function scheduleNextSync(delayOverride) {
  if (lifecycleStopped || typeof window === 'undefined' || typeof setTimeout !== 'function') return;
  if (!cindy || !cindy.node) return;
  if (syncTimer !== null && typeof clearTimeout === 'function') clearTimeout(syncTimer);
  const base = typeof delayOverride === 'number' ? delayOverride : syncDelayMs();
  const delay = Math.max(1000, Math.round(base * (0.85 + Math.random() * 0.3)));
  syncState.nextCheckAt = Date.now() + delay;
  syncTimer = setTimeout(async () => {
    syncTimer = null;
    if (lifecycleStopped) return;
    await syncProviderFromCindy(false).catch(() => {});
  }, delay);
}

function stopLifecycle() {
  if (lifecycleStopped) return;
  lifecycleStopped = true;
  if (syncTimer !== null && typeof clearTimeout === 'function') clearTimeout(syncTimer);
  syncTimer = null;
  try { if (channel && typeof channel.close === 'function') channel.close(); } catch { /* ignore */ }
}

publishHarness(true).catch((e) => console.error('publish failed', e));

cindy.onHostMessage(async function (msg) {
  if (msg.type === 'harnesses-refresh-requested') {
    syncProviderFromCindy(false).catch(() => {}).then(() => publishHarness(true)).catch(() => {});
    return;
  }
  if (msg.type !== 'tool-call' || msg.tool !== 'hermes_status') return;
  const args = msg.args && typeof msg.args === 'object' ? msg.args : {};
  const refresh = args.refresh === true;
  const compact = args.compact === true;
  const providerSync = await syncProviderFromCindy(true);
  await syncBridge(true);
  const statusReq = refresh
    ? { method: 'status', params: { refresh: true }, timeoutMs: 25000 }
    : { method: 'status', params: {} };
  const r = await cindy.node.request(statusReq);
  let publish;
  try { publish = await publishHarness(true, r || null); } catch (e) { publish = { error: 'worker-failed', message: safeMessage(e) }; }
  let health = null;
  try {
    const healthParams = refresh ? { refresh: true, light: true } : { light: true };
    const h = await cindy.node.request({ method: 'connectionHealth', params: healthParams, timeoutMs: refresh ? 25000 : 15000 });
    if (h && h.ok && h.result) health = h.result;
  } catch { /* health summary is optional for the tool result */ }
  const healthSummary = summarizeHealthForTool(health);
  const toolResult = compact
    ? summarizeStatusForTool(r.result, publish, providerSync, healthSummary)
    : Object.assign({}, r.result, { publish, sync: providerSync });
  if (!compact && healthSummary) toolResult.health = healthSummary;
  await cindy.send(r.ok
    ? { type: 'tool-result', callId: msg.callId, ok: true, result: toolResult }
    : { type: 'tool-result', callId: msg.callId, ok: false, errorCode: 'NODE_REQUEST_FAILED', message: r.message });
});

// Settings page <-> logic page protocol over the plugin's BroadcastChannel.
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('hermes-harness') : null;
if (channel) {
  channel.onmessage = async (event) => {
    const msg = event && event.data;
    if (!msg || typeof msg !== 'object' || typeof msg.reqId !== 'string') return;
    try {
      if (msg.type === 'config-get') {
        const r = await cindy.node.request({ method: 'getConfig', params: {} });
        channel.postMessage(r.ok
          ? { type: 'config-result', reqId: msg.reqId, ok: true, config: r.result }
          : { type: 'config-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'config-save') {
        const r = await cindy.node.request({ method: 'setConfig', params: msg.config || {} });
        if (!r.ok) {
          channel.postMessage({ type: 'config-save-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
          return;
        }
        const saved = r.result || {};
        if (!saved.ok) {
          channel.postMessage({ type: 'config-save-result', reqId: msg.reqId, ok: false, error: saved.error || 'invalid-config' });
          return;
        }
        const providerSync = await syncProviderFromCindy(true);
        await syncBridge(true);
        let publish;
        try { publish = await publishHarness(true); } catch (e) { publish = { error: 'worker-failed', message: safeMessage(e) }; }
        channel.postMessage({ type: 'config-save-result', reqId: msg.reqId, ok: true, config: saved.config, publish, sync: providerSync });
        return;
      }
      if (msg.type === 'provider-list') {
        const params = {};
        if (typeof msg.profile === 'string') params.profile = msg.profile.trim();
        const r = await cindy.node.request({ method: 'listCindyProviders', params });
        channel.postMessage(r.ok
          ? { type: 'provider-list-result', reqId: msg.reqId, ok: true, result: r.result }
          : { type: 'provider-list-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'profile-list') {
        const r = await cindy.node.request({ method: 'listProfiles', params: {} });
        channel.postMessage(r.ok
          ? { type: 'profile-list-result', reqId: msg.reqId, ok: true, result: r.result }
          : { type: 'profile-list-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'run-diagnostics') {
        const r = await cindy.node.request({ method: 'runDiagnostics', params: { config: msg.config || {} }, timeoutMs: 45000 });
        channel.postMessage(r.ok
          ? { type: 'run-diagnostics-result', reqId: msg.reqId, ok: true, diagnostics: r.result }
          : { type: 'run-diagnostics-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'env-probe') {
        const r = await cindy.node.request({ method: 'probeEnvironment', params: { config: msg.config || {} }, timeoutMs: 30000 });
        channel.postMessage(r.ok
          ? { type: 'env-probe-result', reqId: msg.reqId, ok: true, probe: r.result }
          : { type: 'env-probe-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'discover-setup') {
        const r = await cindy.node.request({ method: 'discoverSetup', params: { config: msg.config || {} }, timeoutMs: 8000 });
        channel.postMessage(r.ok
          ? { type: 'discover-setup-result', reqId: msg.reqId, ok: true, result: r.result }
          : { type: 'discover-setup-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'test-config') {
        const r = await cindy.node.request({ method: 'testConfig', params: { config: msg.config || {} }, timeoutMs: 45000 });
        channel.postMessage(r.ok
          ? { type: 'test-config-result', reqId: msg.reqId, ok: true, result: r.result }
          : { type: 'test-config-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'connection-health') {
        const params = { config: msg.config || {} };
        if (msg.refresh === true) params.refresh = true;
        const r = await cindy.node.request({ method: 'connectionHealth', params, timeoutMs: 30000 });
        channel.postMessage(r.ok
          ? { type: 'connection-health-result', reqId: msg.reqId, ok: true, health: r.result }
          : { type: 'connection-health-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'sync-preview') {
        const params = {};
        if (typeof msg.providerId === 'string') params.providerId = msg.providerId.trim();
        if (typeof msg.profile === 'string') params.profile = msg.profile.trim();
        if (typeof msg.syncScope === 'string' && msg.syncScope.trim()) params.syncScope = msg.syncScope.trim();
        const r = await cindy.node.request({ method: 'syncPreview', params });
        if (!r.ok) {
          channel.postMessage({ type: 'sync-preview-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        } else if (r.result && r.result.ok === false) {
          channel.postMessage({ type: 'sync-preview-result', reqId: msg.reqId, ok: false, error: r.result.error || 'sync-preview-failed' });
        } else {
          channel.postMessage({ type: 'sync-preview-result', reqId: msg.reqId, ok: true, preview: r.result });
        }
        return;
      }
      if (msg.type === 'model-cache-status') {
        const r = await cindy.node.request({ method: 'modelCacheStatus', params: { config: msg.config || {} } });
        channel.postMessage(r.ok
          ? { type: 'model-cache-status-result', reqId: msg.reqId, ok: true, result: r.result }
          : { type: 'model-cache-status-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'refresh-model-catalog') {
        const r = await cindy.node.request({ method: 'refreshModelCatalog', params: { config: msg.config || {} }, timeoutMs: 35000 });
        channel.postMessage(r.ok
          ? { type: 'refresh-model-catalog-result', reqId: msg.reqId, ok: true, result: r.result }
          : { type: 'refresh-model-catalog-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'sync-now') {
        const sync = await syncProviderFromCindy(true);
        await syncBridge(true);
        channel.postMessage({ type: 'sync-now-result', reqId: msg.reqId, ok: true, sync });
        return;
      }
      if (msg.type === 'sync-history') {
        const r = await cindy.node.request({ method: 'syncHistory', params: {} });
        channel.postMessage(r.ok
          ? { type: 'sync-history-result', reqId: msg.reqId, ok: true, result: r.result }
          : { type: 'sync-history-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'clear-sync-history') {
        const r = await cindy.node.request({ method: 'clearSyncHistory', params: {} });
        channel.postMessage(r.ok
          ? { type: 'clear-sync-history-result', reqId: msg.reqId, ok: true, result: r.result }
          : { type: 'clear-sync-history-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'diagnostics-history') {
        const r = await cindy.node.request({ method: 'diagnosticsHistory', params: {} });
        channel.postMessage(r.ok
          ? { type: 'diagnostics-history-result', reqId: msg.reqId, ok: true, result: r.result }
          : { type: 'diagnostics-history-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'clear-diagnostics-history') {
        const r = await cindy.node.request({ method: 'clearDiagnosticsHistory', params: {} });
        channel.postMessage(r.ok
          ? { type: 'clear-diagnostics-history-result', reqId: msg.reqId, ok: true, result: r.result }
          : { type: 'clear-diagnostics-history-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'health-history') {
        const r = await cindy.node.request({ method: 'healthHistory', params: {} });
        channel.postMessage(r.ok
          ? { type: 'health-history-result', reqId: msg.reqId, ok: true, result: r.result }
          : { type: 'health-history-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'clear-health-history') {
        const r = await cindy.node.request({ method: 'clearHealthHistory', params: {} });
        channel.postMessage(r.ok
          ? { type: 'clear-health-history-result', reqId: msg.reqId, ok: true, result: r.result }
          : { type: 'clear-health-history-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'list-backups') {
        const params = {};
        if (typeof msg.profile === 'string' && msg.profile.trim()) params.profile = msg.profile.trim();
        const r = await cindy.node.request({ method: 'listBackups', params });
        channel.postMessage(r.ok
          ? { type: 'list-backups-result', reqId: msg.reqId, ok: true, result: r.result }
          : { type: 'list-backups-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'preview-backup') {
        const params = { name: typeof msg.name === 'string' ? msg.name : '' };
        if (typeof msg.profile === 'string' && msg.profile.trim()) params.profile = msg.profile.trim();
        const r = await cindy.node.request({ method: 'previewRestoreBackup', params, timeoutMs: 15000 });
        channel.postMessage(r.ok
          ? { type: 'preview-backup-result', reqId: msg.reqId, ok: true, result: r.result }
          : { type: 'preview-backup-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'restore-backup') {
        const params = { name: typeof msg.name === 'string' ? msg.name : '' };
        if (typeof msg.profile === 'string' && msg.profile.trim()) params.profile = msg.profile.trim();
        const r = await cindy.node.request({ method: 'restoreBackup', params, timeoutMs: 15000 });
        channel.postMessage(r.ok
          ? { type: 'restore-backup-result', reqId: msg.reqId, ok: true, result: r.result }
          : { type: 'restore-backup-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'export-config') {
        const params = {};
        if (msg.config && typeof msg.config === 'object') params.config = msg.config;
        const r = await cindy.node.request({ method: 'exportConfig', params, timeoutMs: 15000 });
        channel.postMessage(r.ok
          ? { type: 'export-config-result', reqId: msg.reqId, ok: true, result: r.result }
          : { type: 'export-config-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'export-support-bundle') {
        const params = {};
        if (msg.config && typeof msg.config === 'object') params.config = msg.config;
        const r = await cindy.node.request({ method: 'exportSupportBundle', params, timeoutMs: 15000 });
        channel.postMessage(r.ok
          ? { type: 'export-support-bundle-result', reqId: msg.reqId, ok: true, result: r.result }
          : { type: 'export-support-bundle-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'preview-import-config') {
        const r = await cindy.node.request({
          method: 'previewImportConfig',
          params: { text: typeof msg.text === 'string' ? msg.text : '' },
          timeoutMs: 15000,
        });
        channel.postMessage(r.ok
          ? { type: 'preview-import-config-result', reqId: msg.reqId, ok: true, result: r.result }
          : { type: 'preview-import-config-result', reqId: msg.reqId, ok: false, error: r.message || 'worker-failed' });
        return;
      }
      if (msg.type === 'status-refresh') {
        let status = null;
        try {
          const st = await cindy.node.request({ method: 'status', params: { refresh: true }, timeoutMs: 25000 });
          if (st && st.ok && st.result) status = st.result;
        } catch { /* publish still reports the current cached state */ }
        const publish = await publishHarness(true);
        channel.postMessage({ type: 'status-result', reqId: msg.reqId, ok: true, publish, status });
      }
    } catch (e) {
      if (msg.type === 'config-get' || msg.type === 'config-save') {
        channel.postMessage({ type: msg.type === 'config-get' ? 'config-result' : 'config-save-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'status-refresh') {
        channel.postMessage({ type: 'status-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'sync-preview') {
        channel.postMessage({ type: 'sync-preview-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'profile-list') {
        channel.postMessage({ type: 'profile-list-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'provider-list') {
        channel.postMessage({ type: 'provider-list-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'env-probe') {
        channel.postMessage({ type: 'env-probe-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'discover-setup') {
        channel.postMessage({ type: 'discover-setup-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'test-config') {
        channel.postMessage({ type: 'test-config-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'connection-health') {
        channel.postMessage({ type: 'connection-health-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'run-diagnostics') {
        channel.postMessage({ type: 'run-diagnostics-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'model-cache-status') {
        channel.postMessage({ type: 'model-cache-status-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'refresh-model-catalog') {
        channel.postMessage({ type: 'refresh-model-catalog-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'sync-now') {
        channel.postMessage({ type: 'sync-now-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'sync-history') {
        channel.postMessage({ type: 'sync-history-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'clear-sync-history') {
        channel.postMessage({ type: 'clear-sync-history-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'diagnostics-history') {
        channel.postMessage({ type: 'diagnostics-history-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'clear-diagnostics-history') {
        channel.postMessage({ type: 'clear-diagnostics-history-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'health-history') {
        channel.postMessage({ type: 'health-history-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'clear-health-history') {
        channel.postMessage({ type: 'clear-health-history-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'list-backups') {
        channel.postMessage({ type: 'list-backups-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'preview-backup') {
        channel.postMessage({ type: 'preview-backup-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'restore-backup') {
        channel.postMessage({ type: 'restore-backup-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'export-config') {
        channel.postMessage({ type: 'export-config-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'export-support-bundle') {
        channel.postMessage({ type: 'export-support-bundle-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      } else if (msg.type === 'preview-import-config') {
        channel.postMessage({ type: 'preview-import-config-result', reqId: msg.reqId, ok: false, error: 'worker-failed' });
      }
    }
  };
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', stopLifecycle);
  window.addEventListener('beforeunload', stopLifecycle);
}
