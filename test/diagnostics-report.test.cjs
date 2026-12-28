'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const report = require('../node/diagnostics-report.cjs');

test('redacts bearer tokens, api keys, assignments, URL credentials and private keys', () => {
  const input = [
    'Authorization: Bearer abc.DEF-123=_',
    'provider key sk-abcdef1234567890',
    'api_key=topsecret-value token: "tok-value" password=hunter2',
    'url https://alice:secretpass@example.test/v1',
    '-----BEGIN RSA PRIVATE KEY-----',
    'MIIBOgIBAAJBAK1234567890',
    '-----END RSA PRIVATE KEY-----',
  ].join('\n');
  const out = report.redactSensitiveText(input);
  assert.ok(!out.includes('abc.DEF-123=_'));
  assert.ok(!out.includes('sk-abcdef1234567890'));
  assert.ok(!out.includes('topsecret-value'));
  assert.ok(!out.includes('tok-value'));
  assert.ok(!out.includes('hunter2'));
  assert.ok(!out.includes('secretpass'));
  assert.ok(!out.includes('MIIBOgIBAAJBAK1234567890'));
  assert.ok(out.includes('Authorization: [REDACTED]'));
  assert.equal(report.redactSensitiveText('use Bearer standalone-token'), 'use Bearer [REDACTED]');
  assert.ok(out.includes('https://[REDACTED]@example.test/v1'));
  assert.ok(out.includes('[REDACTED PRIVATE KEY]'));
  assert.equal(report.redactSensitiveText('plain status: ok'), 'plain status: ok');
});

test('sanitizes structured checks and builds a redacted diagnostics report', () => {
  const check = report.sanitizeCheck({
    id: 'sync', ok: false, value: 'https://user:pw@example.test/v1',
    error: 'token=leak-me', message: 'Authorization: Bearer leak-me-too',
  });
  assert.ok(!JSON.stringify(check).includes('pw@'));
  assert.ok(!JSON.stringify(check).includes('leak-me'));

  const text = report.buildDiagnosticsReport(
    { mode: 'ssh', profile: 'work', sshProfile: 'remote', syncScope: 'url+models' },
    {
      ok: false, generatedAt: '2026-12-17T00:00:00.000Z', pluginVersion: '1.9.1',
      target: 'root@example.test', provider: { id: 'newapi', auto: true, autoSource: 'hermes-profile', hermesProvider: 'newapi' },
      checks: [
        { id: 'profiles', ok: true, value: ['default', 'work'], selected: 'work' },
        { id: 'cindyProvider', ok: false, value: 'newapi', error: 'secret=hidden' },
      ],
      remoteWorkspace: { supported: false, reason: 'gateway parked' },
      error: 'password=hidden-too',
    },
  );
  assert.match(text, /^Hermes Harness diagnostics\n/);
  assert.match(text, /generatedAt: 2026-12-17T00:00:00\.000Z/);
  assert.match(text, /pluginVersion: 1\.9\.1/);
  assert.match(text, /pluginVersion: 1\.9\.1/);
  assert.match(text, /mode: ssh/);
  assert.match(text, /profile: work/);
  assert.match(text, /sshProfile: remote/);
  assert.match(text, /provider: newapi auto=hermes-profile hermesProvider=newapi/);
  assert.match(text, /- \[OK\] profiles: default, work \| selected=work/);
  assert.match(text, /- \[FAIL\] cindyProvider: newapi \| error=secret=\[REDACTED\]/);
  assert.match(text, /remoteWorkspace: not supported \(gateway parked\)/);
  assert.match(text, /error: password=\[REDACTED\]/);
  assert.ok(!text.includes('hidden'));
  assert.ok(text.endsWith('\n'));
});

test('diagnostic filenames are timestamped txt files', () => {
  const name = report.diagnosticFilename(new Date(2026, 11, 17, 5, 6, 7));
  assert.equal(name, 'hermes-harness-diagnostics-20261217-050607.txt');
});


test('diagnostics suggestions cover slow startup, network/TLS, skipped provider sync and stale model cache', () => {
  const suggestions = report.buildSuggestions({
    ok: false,
    mode: 'http',
    timings: { versionMs: 1200, acpCheckMs: 3200, totalMs: 3500 },
    modelCache: { source: 'local', hasCache: true, stale: true, lastError: 'probe timeout' },
    checks: [
      { id: 'health', ok: false, error: 'TLS handshake timed out (schannel)' },
      { id: 'cindyProvider', ok: true, value: 'skipped (no Cindy provider configured)' },
    ],
  });
  const codes = suggestions.map((s) => s.code);
  for (const code of ['slow-hermes-startup', 'network-tls-proxy', 'cindy-provider-unconfigured', 'model-cache-stale']) {
    assert.ok(codes.includes(code), 'missing diagnostic suggestion ' + code);
  }
  assert.equal(new Set(codes).size, codes.length);

  const text = report.buildDiagnosticsReport(
    { mode: 'local', profile: 'cindy' },
    {
      ok: true, generatedAt: '2026-12-21T00:00:00.000Z', pluginVersion: '1.18.4',
      checks: [], suggestions,
      modelCache: { source: 'local', modelCount: 2, fresh: false, lastError: 'timeout', nextRefreshAt: 123456 },
    },
  );
  assert.match(text, /modelCache: source=local models=2 fresh=false lastError=timeout nextRefreshAt=123456/);
  assert.match(text, /- \[warning\] network-tls-proxy:/);
});

test('builds actionable localized suggestion codes for failed checks and includes them in report', () => {
  const suggestions = report.buildSuggestions({
    ok: false, mode: 'http', checks: [
      { id: 'baseUrl', ok: false, error: 'invalid-baseUrl' },
      { id: 'security', ok: false, error: 'insecure-http-unconfirmed' },
      { id: 'token', ok: false, error: 'missing-token' },
      { id: 'capabilities', ok: false, error: 'HTTP 401 authentication failed' },
      { id: 'health', ok: false, error: 'ECONNREFUSED' },
      { id: 'profileConfig', ok: false, error: 'profile-config-not-found' },
      { id: 'hermes', ok: false, error: 'hermes-not-found' },
      { id: 'acp', ok: false, error: 'acp-check-failed' },
      { id: 'cindyProvider', ok: false, error: 'cindy-db-not-found' },
      { id: 'sync', ok: false, error: 'config-write-failed' },
      { id: 'modelDiscovery', ok: false, error: 'no-models-discovered' },
    ],
  });
  const codes = suggestions.map((s) => s.code);
  for (const code of ['http-url', 'http-https', 'http-token', 'http-auth', 'http-reachability', 'profile-missing', 'hermes-missing', 'acp-check', 'cindy-provider', 'config-fix', 'model-discovery']) {
    assert.ok(codes.includes(code), 'missing suggestion ' + code);
  }
  assert.equal(new Set(codes).size, codes.length, 'suggestion codes must be deduplicated');
  assert.ok(suggestions.every((s) => s.message && s.severity));

  const ssh = report.buildSuggestions({ ok: false, mode: 'ssh', checks: [
    { id: 'home', ok: false, error: 'remote-home-unavailable' },
    { id: 'hermes', ok: false, error: 'hermes-not-found' },
  ] });
  assert.deepEqual(ssh.map((s) => s.code), ['ssh-home', 'ssh-hermes-path']);

  const fallback = report.buildSuggestions({ ok: false, mode: 'local', error: 'invalid-profile', checks: [] });
  assert.deepEqual(fallback.map((s) => s.code), ['fix-config']);

  const text = report.buildDiagnosticsReport(
    { mode: 'http', profile: 'work', syncScope: 'url' },
    {
      ok: false, generatedAt: '2026-12-17T00:00:00.000Z', pluginVersion: '1.14.0', target: 'https://x',
      checks: [], suggestions, remoteWorkspace: { supported: false, reason: 'http' }, error: 'failed',
    },
  );
  assert.match(text, /suggestions:\n- \[error\] http-url: Enter a valid HTTPS base URL/);
  assert.match(text, /- \[warning\] model-discovery:/);
  assert.match(text, /remoteWorkspace: not supported \(http\)/);

  const withCaps = report.buildDiagnosticsReport(
    { mode: 'http', profile: 'work', syncScope: 'url' },
    {
      ok: true,
      generatedAt: '2026-12-21T00:00:00.000Z',
      pluginVersion: '1.15.0',
      operationId: 'diag-0123456789ab',
      target: 'https://x',
      checks: [],
      capabilitiesSummary: {
        version: '1.0.8',
        runtimeMode: 'server',
        toolExecution: 'remote',
        featureCount: 4,
        sessionCapabilities: ['close', 'fork', 'list', 'resume'],
      },
      relatedSync: { operationId: 'sync-fedcba987654', ok: true, providerId: 'newapi', scope: 'url' },
    },
  );
  assert.match(withCaps, /operationId: diag-0123456789ab/);
  assert.match(withCaps, /httpCapabilities: v1\.0\.8 runtime=server tools=remote features=4 sessions=close,fork,list,resume/);
  assert.match(withCaps, /relatedSync: sync-fedcba987654 ok newapi url/);
});

test('diagnostics report includes status cache recovery details and provider drift guidance', () => {
  const suggestions = report.buildSuggestions({
    ok: false,
    mode: 'local',
    providerDrift: { kinds: ['baseUrl', 'models'], baseUrlChanged: true, models: { added: 1, removed: 1 }, defaultModelChanged: false },
    checks: [{ id: 'sync', ok: true, value: 'scope=full changed=yes changes=2' }],
  });
  const drift = suggestions.find((s) => s.code === 'provider-drift');
  assert.ok(drift);
  assert.equal(drift.checkId, 'sync');
  assert.equal(drift.severity, 'warning');

  const importError = report.buildSuggestions({ ok: false, mode: '', error: 'unsupported-config-version', checks: [] });
  assert.deepEqual(importError.map((s) => s.code), ['config-import-fix']);

  const text = report.buildDiagnosticsReport(
    { mode: 'local', profile: 'cindy', syncScope: 'url' },
    {
      ok: false, generatedAt: '2026-12-24T00:00:00.000Z', pluginVersion: '1.20.0',
      checks: [],
      statusCache: {
        ok: false, failureCount: 2, lastAttemptAt: 1766550000000,
        lastSuccessAt: 1766540000000, nextRetryAt: 1766550060000, errorCode: 'timeout',
      },
      providerDrift: { kinds: ['baseUrl', 'models'], baseUrlChanged: true, models: { added: 1, removed: 1 } },
      modelCache: { source: 'local', modelCount: 2, fresh: true },
      suggestions,
    },
  );
  assert.match(text, /statusCache: ok=false failures=2 lastAttemptAt=1766550000000 lastSuccessAt=1766540000000 nextRetryAt=1766550060000 errorCode=timeout/);
  assert.match(text, /- \[warning\] provider-drift:/);
  assert.ok(!text.includes('old config text'));
});

test('diagnostics report includes health history summary and recurring failure guidance', () => {
  const recent = [
    { at: 1766550000000, state: 'blocked', reasonCode: 'gateway-stopped', failureCount: 3, lastError: 'token=health-secret' },
    { at: 1766540000000, state: 'blocked', reasonCode: 'status-failed', failureCount: 2, lastError: '' },
    { at: 1766530000000, state: 'blocked', reasonCode: 'profile-missing', failureCount: 0, lastError: '' },
  ];
  const suggestions = report.buildSuggestions({
    ok: false,
    mode: 'local',
    healthHistory: { count: 3, blockedCount: 3, degradedCount: 0, unhealthyCount: 3, recent },
    checks: [],
  });
  assert.ok(suggestions.some((s) => s.code === 'recurring-health-failure'));
  const text = report.buildDiagnosticsReport(
    { mode: 'local', profile: 'work', syncScope: 'url' },
    {
      ok: false, generatedAt: '2026-12-24T00:00:00.000Z', pluginVersion: '1.21.0', checks: [], suggestions,
      healthHistory: {
        count: 3, unhealthyCount: 3, blockedCount: 3, degradedCount: 0,
        lastChangeAt: 1766550000000, lastState: 'blocked', lastReasonCode: 'gateway-stopped', recent,
      },
    },
  );
  assert.match(text, /healthHistory: entries=3 unhealthy=3 blocked=3 degraded=0 lastChangeAt=2025-12-24T/);
  assert.match(text, /lastState=blocked lastReason=gateway-stopped/);
  assert.match(text, /- 2025-12-24T.* state=blocked reason=gateway-stopped failures=3 error=token=\[REDACTED\]/);
  assert.match(text, /- \[warning\] recurring-health-failure:/);
  assert.ok(!text.includes('health-secret'));
});
