'use strict';

/** Redacted diagnostics report helpers. */

function redactSensitiveText(text) {
  return String(text == null ? '' : text)
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED PRIVATE KEY]')
    .replace(/\b(authorization["'\s:=]+)(?:Bearer|Basic|Token)\s+[^\s"']+/gi, '$1[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9_-]{6,})/g, '[REDACTED]')
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|token|secret|password|passwd|authorization)["'\s:=]+)([^\s"']+)/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)[^@\s/]+@/gi, '$1[REDACTED]@');
}

function sanitizeCheck(check) {
  if (!check || typeof check !== 'object') return check;
  const out = Object.assign({}, check);
  if (typeof out.value === 'string') out.value = redactSensitiveText(out.value);
  if (typeof out.error === 'string') out.error = redactSensitiveText(out.error);
  if (typeof out.message === 'string') out.message = redactSensitiveText(out.message);
  if (typeof out.path === 'string') out.path = redactSensitiveText(out.path);
  return out;
}

function formatCheckValue(check) {
  if (!check) return '';
  if (Array.isArray(check.value)) return check.value.join(', ');
  if (check.value !== undefined && check.value !== null && check.value !== '') return String(check.value);
  if (check.path) return String(check.path);
  return '';
}

function buildDiagnosticsReport(cfg, result) {
  const lines = [
    'Hermes Harness diagnostics',
    'generatedAt: ' + result.generatedAt,
    'pluginVersion: ' + result.pluginVersion,
    'mode: ' + cfg.mode,
    'target: ' + (result.target || ''),
    'profile: ' + (cfg.profile || 'default'),
    'sshProfile: ' + (cfg.sshProfile || 'default'),
    'syncScope: ' + (cfg.syncScope || 'url'),
    'overall: ' + (result.ok ? 'ok' : 'failed'),
  ];
  if (result.operationId) lines.splice(2, 0, 'operationId: ' + String(result.operationId));
  if (result.relatedSync && typeof result.relatedSync === 'object') {
    const rs = result.relatedSync;
    const rsParts = [rs.operationId || '', rs.ok ? 'ok' : 'failed'];
    if (rs.providerId) rsParts.push(rs.providerId);
    if (rs.scope) rsParts.push(rs.scope);
    if (!rs.ok && rs.error) rsParts.push('error=' + rs.error);
    lines.push('relatedSync: ' + rsParts.filter(Boolean).join(' '));
  }
  if (result.timings && typeof result.timings === 'object') {
    const timingParts = [];
    for (const key of ['versionMs', 'acpCheckMs', 'sshMs', 'httpMs', 'totalMs']) {
      const value = result.timings[key];
      if (typeof value === 'number' && Number.isFinite(value)) timingParts.push(key.replace(/Ms$/, '') + '=' + Math.round(value) + 'ms');
    }
    if (timingParts.length) lines.push('timings: ' + timingParts.join(' '));
  }
  if (result.updateLock && result.updateLock.active) {
    const lock = result.updateLock;
    lines.push('updateLock: active' + (lock.pid ? ' (pid=' + lock.pid + ')' : '') + (lock.source ? ' source=' + lock.source : ''));
  }
  if (result.statusCache && typeof result.statusCache === 'object') {
    const sc = result.statusCache;
    const scParts = [];
    if (typeof sc.ok === 'boolean') scParts.push('ok=' + sc.ok);
    if (typeof sc.failureCount === 'number') scParts.push('failures=' + sc.failureCount);
    if (sc.lastAttemptAt) scParts.push('lastAttemptAt=' + sc.lastAttemptAt);
    if (sc.lastSuccessAt) scParts.push('lastSuccessAt=' + sc.lastSuccessAt);
    if (sc.nextRetryAt) scParts.push('nextRetryAt=' + sc.nextRetryAt);
    if (sc.errorCode) scParts.push('errorCode=' + sc.errorCode);
    if (scParts.length) lines.push('statusCache: ' + scParts.join(' '));
  }
  if (result.healthHistory && typeof result.healthHistory === 'object' && Number(result.healthHistory.count) > 0) {
    const hh = result.healthHistory;
    const hhParts = [];
    if (typeof hh.count === 'number') hhParts.push('entries=' + hh.count);
    if (typeof hh.unhealthyCount === 'number') hhParts.push('unhealthy=' + hh.unhealthyCount);
    if (typeof hh.blockedCount === 'number') hhParts.push('blocked=' + hh.blockedCount);
    if (typeof hh.degradedCount === 'number') hhParts.push('degraded=' + hh.degradedCount);
    if (hh.lastChangeAt) hhParts.push('lastChangeAt=' + new Date(hh.lastChangeAt).toISOString());
    if (hh.lastState) hhParts.push('lastState=' + hh.lastState);
    if (hh.lastReasonCode) hhParts.push('lastReason=' + hh.lastReasonCode);
    if (hhParts.length) lines.push('healthHistory: ' + hhParts.join(' '));
    const recent = Array.isArray(hh.recent) ? hh.recent.slice(0, 5) : [];
    for (const entry of recent) {
      if (!entry) continue;
      const ep = [];
      if (entry.at) ep.push(new Date(entry.at).toISOString());
      if (entry.state) ep.push('state=' + entry.state);
      if (entry.reasonCode) ep.push('reason=' + entry.reasonCode);
      if (entry.failureCount) ep.push('failures=' + entry.failureCount);
      if (entry.lastError) ep.push('error=' + entry.lastError);
      if (ep.length) lines.push('  - ' + ep.join(' '));
    }
  }
  if (result.modelCache && typeof result.modelCache === 'object') {
    const mc = result.modelCache;
    const mcParts = [];
    if (mc.source) mcParts.push('source=' + mc.source);
    if (typeof mc.modelCount === 'number') mcParts.push('models=' + mc.modelCount);
    if (typeof mc.fresh === 'boolean') mcParts.push('fresh=' + mc.fresh);
    if (mc.lastError) mcParts.push('lastError=' + mc.lastError);
    if (mc.nextRefreshAt) mcParts.push('nextRefreshAt=' + mc.nextRefreshAt);
    if (mcParts.length) lines.push('modelCache: ' + mcParts.join(' '));
  }
  if (result.provider) {
    var providerParts = [String(result.provider.id || '')];
    if (result.provider.auto) providerParts.push('auto=' + (result.provider.autoSource || 'true'));
    else providerParts.push('explicit');
    if (result.provider.hermesProvider) providerParts.push('hermesProvider=' + result.provider.hermesProvider);
    lines.push('provider: ' + providerParts.filter(Boolean).join(' '));
  }
  lines.push('checks:');
  for (const check of result.checks || []) {
    const parts = [];
    const value = formatCheckValue(check);
    if (value) parts.push(value);
    if (check.selected && check.id === 'profiles') parts.push('selected=' + check.selected);
    if (!check.ok && check.error) parts.push('error=' + check.error);
    lines.push('- [' + (check.ok ? 'OK' : 'FAIL') + '] ' + check.id + (parts.length ? ': ' + parts.join(' | ') : ''));
  }
  if (Array.isArray(result.suggestions) && result.suggestions.length) {
    lines.push('suggestions:');
    for (const item of result.suggestions) {
      if (!item) continue;
      lines.push('- [' + (item.severity || 'warning') + '] ' + item.code + (item.message ? ': ' + item.message : ''));
    }
  }
  if (result.capabilitiesSummary && typeof result.capabilitiesSummary === 'object') {
    const cs = result.capabilitiesSummary;
    const csParts = [];
    if (cs.version) csParts.push('v' + String(cs.version));
    if (cs.runtimeMode) csParts.push('runtime=' + String(cs.runtimeMode));
    if (cs.toolExecution) csParts.push('tools=' + String(cs.toolExecution));
    if (typeof cs.featureCount === 'number' && cs.featureCount > 0) csParts.push('features=' + cs.featureCount);
    if (Array.isArray(cs.sessionCapabilities) && cs.sessionCapabilities.length) {
      csParts.push('sessions=' + cs.sessionCapabilities.join(','));
    }
    if (csParts.length) lines.push('httpCapabilities: ' + csParts.join(' '));
  }
  if (result.remoteWorkspace) {
    const rw = result.remoteWorkspace;
    lines.push('remoteWorkspace: ' + (rw.supported ? 'supported' : 'not supported') + (rw.reason ? ' (' + rw.reason + ')' : ''));
  }
  if (!result.ok && result.error) lines.push('error: ' + result.error);
  return redactSensitiveText(lines.join('\n') + '\n');
}

function buildSuggestions(result) {
  const out = [];
  const seen = new Set();
  const add = (code, checkId, message, severity) => {
    if (!code || seen.has(code)) return;
    seen.add(code);
    out.push({ code, checkId: checkId || '', severity: severity || 'warning', message: message || code });
  };
  const checks = result && Array.isArray(result.checks) ? result.checks : [];
  const failed = checks.filter((c) => c && !c.ok);
  for (const check of failed) {
    const id = String(check.id || '');
    const error = String(check.error || '');
    if (error === 'hermes-update-in-progress' || /another hermes update is already running|update is already in progress/i.test(error)) {
      add('hermes-update', id, 'A Hermes update is in progress; wait for it to finish, then check the connection again.', 'warning');
      continue;
    }
    if (id === 'baseUrl') add('http-url', id, 'Enter a valid HTTPS base URL (or a confirmed plaintext HTTP URL).', 'error');
    if (id === 'security') add('http-https', id, 'Use https://, or confirm the plaintext HTTP risk in settings and save again.', 'error');
    if (id === 'token') add('http-token', id, 'Enter and save the Hermes API Token in the settings page.', 'error');
    if (id === 'capabilities' || id === 'models' || id === 'health') {
      if (/401|403|authentication|unauthor/i.test(error)) add('http-auth', id, 'The token was rejected; generate a valid API_SERVER_KEY and save it again.', 'error');
      else add('http-reachability', id, 'Check that the Hermes API Server is running, reachable, and not blocked by proxy or firewall.', 'warning');
    }
    if (id === 'profiles' || id === 'profileConfig') add('profile-missing', id, 'Choose an existing Hermes profile or create its config.yaml first.', 'error');
    if (id === 'home') add('ssh-home', id, 'Check SSH login permission and the remote $HOME environment.', 'error');
    if (id === 'hermes') {
      if (result && result.mode === 'ssh') add('ssh-hermes-path', id, 'Set a remote executable hermes path such as /opt/hermes/bin/hermes.', 'error');
      else add('hermes-missing', id, 'Install Hermes or set an executable hermes path in settings.', 'error');
    }
    if (id === 'acp') add('acp-check', id, 'Run hermes acp --check to inspect dependencies and reinstall Hermes if needed.', 'error');
    if (id === 'cindyProvider' || id === 'sync') {
      if (['config-not-found', 'config-busy', 'config-write-failed', 'backup-failed', 'invalid-syncScope'].includes(error)) {
        add('config-fix', id, 'Check that the Hermes profile config is readable/writable and restore a backup if needed.', 'error');
      } else {
        add('cindy-provider', id, 'Open Cindy model provider settings, verify a provider with a valid baseUrl, and select it again.', 'error');
      }
    }
    if (id === 'modelDiscovery') add('model-discovery', id, 'Make sure the Hermes provider has chat models configured, then refresh models or check again.', 'warning');
  }
  if (result && result.timings && typeof result.timings === 'object') {
    const t = result.timings;
    if ((Number(t.totalMs) >= 3000) || (Number(t.versionMs) >= 2500) || (Number(t.acpCheckMs) >= 3000)) {
      add('slow-hermes-startup', '', 'Hermes CLI startup is slow; check disk/antivirus load and consider a local warm cache or lighter profile.', 'warning');
    }
  }
  const networkError = failed.map((c) => String(c.error || '')).find((e) => /timed out|timeout|tls|ssl|handshake|schannel|econnreset|econnrefused|enotfound|eai_again|unexpected eof|proxy/i.test(e));
  if (networkError) add('network-tls-proxy', '', 'Network, TLS, proxy or timeout errors were detected; check connectivity, proxy bypass rules, and TLS stability.', 'warning');
  if (checks.some((c) => (c.id === 'cindyProvider' || c.id === 'sync') && c.ok && /skipped \(no Cindy provider configured\)/i.test(String(c.value || '')))) {
    add('cindy-provider-unconfigured', '', 'No Cindy custom provider is configured, so provider sync is skipped; this is normal when Hermes manages its own models.', 'warning');
  }
  if (result && result.modelCache && typeof result.modelCache === 'object'
    && (result.modelCache.lastError || result.modelCache.stale)) {
    add('model-cache-stale', '', 'The model cache is stale or its last refresh failed; refresh models from the maintenance actions.', 'warning');
  }
  if (result && result.providerDrift && Array.isArray(result.providerDrift.kinds) && result.providerDrift.kinds.length) {
    add('provider-drift', 'sync', 'Hermes profile provider settings differ from the current Cindy provider; run Sync now to reconcile.', 'warning');
  }
  if (result && result.healthHistory && Array.isArray(result.healthHistory.recent)) {
    const blockedRecent = result.healthHistory.recent.filter((e) => e && e.state === 'blocked').length;
    if (blockedRecent >= 3) {
      add('recurring-health-failure', '', 'Health checks repeatedly reported blocked; review the health history and resolve the recurring cause before retrying.', 'warning');
    }
  }
  if (result && result.ok === false && result.error && !out.length) {
    const code = String(result.error);
    if (code === 'hermes-update-in-progress') add('hermes-update', '', 'A Hermes update is in progress; wait for it to finish, then check the connection again.', 'warning');
    else if (result.mode === 'ssh' && /sshHost|invalid-ssh/i.test(code)) add('ssh-target', '', 'Check the SSH target format, host reachability and login permission.', 'error');
    else if (/profile/i.test(code)) add('fix-config', '', 'Fix the profile name or settings values and save again.', 'error');
    else if (['config-file-too-large', 'invalid-config-file', 'unsupported-config-version'].includes(code)) {
      add('config-import-fix', '', 'Check the config file format, version and size, then try importing again.', 'error');
    }
    else add('generic-check', '', 'Resolve the failed checks and run diagnostics again.', 'warning');
  }
  return out;
}

function diagnosticFilename(date) {
  const d = date instanceof Date ? date : new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return 'hermes-harness-diagnostics-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate())
    + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + '.txt';
}

module.exports = {
  redactSensitiveText,
  sanitizeCheck,
  formatCheckValue,
  buildSuggestions,
  buildDiagnosticsReport,
  diagnosticFilename,
};
