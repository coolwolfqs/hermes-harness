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
  if (result.remoteWorkspace) {
    const rw = result.remoteWorkspace;
    lines.push('remoteWorkspace: ' + (rw.supported ? 'supported' : 'not supported') + (rw.reason ? ' (' + rw.reason + ')' : ''));
  }
  if (!result.ok && result.error) lines.push('error: ' + result.error);
  return redactSensitiveText(lines.join('\n') + '\n');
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
  buildDiagnosticsReport,
  diagnosticFilename,
};
