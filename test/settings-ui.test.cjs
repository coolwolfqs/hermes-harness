'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

class FakeElement {
  constructor(id, tag) {
    this.id = id || '';
    this.tagName = String(tag || 'div').toUpperCase();
    this.children = [];
    this.options = [];
    this.parent = null;
    this.listeners = {};
    this.attributes = {};
    this.style = {};
    this.dataset = {};
    this.className = '';
    this.type = '';
    this._text = '';
    this._value = '';
    this._innerHTML = '';
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.placeholder = '';
    this.href = '';
    this.download = '';
    this.files = [];
  }
  get textContent() { return this._text; }
  set textContent(value) { this._text = String(value == null ? '' : value); }
  get value() { return this._value; }
  set value(value) { this._value = String(value == null ? '' : value); }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(value) {
    this._innerHTML = String(value == null ? '' : value);
    this.children = [];
    if (this.tagName === 'SELECT') this.options = [];
  }
  appendChild(child) {
    if (child.parent) child.remove();
    child.parent = this;
    this.children.push(child);
    if (this.tagName === 'SELECT' && child.tagName === 'OPTION') this.options.push(child);
    return child;
  }
  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    if (this.tagName === 'SELECT') {
      const opt = this.options.indexOf(child);
      if (opt >= 0) this.options.splice(opt, 1);
    }
    child.parent = null;
    return child;
  }
  remove() { if (this.parent) this.parent.removeChild(this); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name]; }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(type, fn) { (this.listeners[type] || (this.listeners[type] = [])).push(fn); }
  async dispatch(type, event) {
    const evt = Object.assign({ type, target: this, preventDefault() {} }, event || {});
    for (const fn of this.listeners[type] || []) await fn(evt);
  }
  async click() {
    if (this.tagName === 'A' && this._onClick) { this._onClick(this); return; }
    return this.dispatch('click', {});
  }
  select() { this.selected = true; }
}

function buildSettingsHarness(options) {
  const hostLocale = options && options.locale ? options.locale : 'zh-CN';
  const failTypes = new Set((options && options.fail) || []);
  const empty = !!(options && options.empty);
  const html = fs.readFileSync(path.join(ROOT, 'settings.html'), 'utf8');
  const elements = {};
  const tagRe = /<([a-z0-9]+)[^>]*\bid="([^"]+)"[^>]*>/gi;
  let match;
  while ((match = tagRe.exec(html))) {
    const tag = match[1];
    const id = match[2];
    const el = new FakeElement(id, tag);
    if (/type="checkbox"/i.test(match[0])) el.type = 'checkbox';
    if (/hidden(?:\s|>)/i.test(match[0])) el.hidden = true;
    elements[id] = el;
  }
  const selectRe = /<select[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/select>/gi;
  while ((match = selectRe.exec(html))) {
    const el = elements[match[1]];
    if (!el) continue;
    const optRe = /<option\s+value="([^"]*)"/gi;
    let opt;
    while ((opt = optRe.exec(match[2]))) {
      const option = new FakeElement('', 'option');
      option.value = opt[1];
      option.textContent = opt[1];
      el.appendChild(option);
    }
  }
  const body = new FakeElement('body', 'body');
  const requests = [];
  const downloads = [];
  const copied = [];
  const blobs = [];
  const postedResponses = [];
  const now = new Date();

  const baseConfig = {
    mode: 'local', profile: 'cindy', hermesPath: '', cindyProviderId: 'newapi', syncScope: 'url',
    sshHost: '', sshCwd: '', sshPort: '', sshIdentityFile: '', sshProxyJump: '',
    sshHermesPath: '', sshExtraArgs: '', sshProfile: '', baseUrl: '', allowInsecureHttp: false,
  };

  function providerList(profile) {
    if (profile === 'work') {
      return {
        ok: true,
        autoProviderId: 'api-b', autoSource: 'hermes-profile', hermesProvider: 'api-b', hermesProviderSource: 'model.provider',
        providers: [
          { id: 'newapi', name: 'Locl-API', baseUrl: 'http://10.1.1.22:3000/v1', runtimeKeys: ['pi'], modelCount: 19 },
          { id: 'api-b', name: 'Work API', baseUrl: 'http://work.local/v1', runtimeKeys: ['pi'], modelCount: 7 },
        ],
      };
    }
    return {
      ok: true,
      autoProviderId: 'newapi', autoSource: 'hermes-profile', hermesProvider: 'newapi', hermesProviderSource: 'model.provider',
      providers: [
        { id: 'newapi', name: 'Locl-API', baseUrl: 'http://10.1.1.22:3000/v1', runtimeKeys: ['pi'], modelCount: 19 },
        { id: 'other', name: 'Other', baseUrl: 'http://other.local/v1', runtimeKeys: ['claude-code'], modelCount: 2 },
      ],
    };
  }

  const modelCache = {
    ok: true, source: 'local', kind: 'acp', hasCache: true, hit: true, modelCount: 3,
    fresh: true, stale: false, updatedAt: now.getTime(), lastSuccessAt: now.getTime(),
    lastAttemptAt: now.getTime(), lastError: null, ttlMs: 1800000, failureRetryMs: 60000,
    nextRefreshAt: now.getTime() + 1800000, refreshing: false,
  };
  const publish = {
    http: 200, available: true, models: 3,
    sync: { ok: true, providerId: 'newapi', baseUrl: 'http://10.1.1.22:3000/v1' },
    modelCache,
  };

  const initialConfig = Object.assign({}, baseConfig, (options && options.config) || {});
  const emptyCache = Object.assign({}, modelCache, { hasCache: false, hit: false, modelCount: 0, fresh: false, updatedAt: null });
  let healthCallCount = 0;
  let healthHistoryCleared = false;

  function responseFor(msg) {
    if (failTypes.has(msg.type)) return { type: msg.type + '-result', reqId: msg.reqId, ok: false, error: 'worker-failed' };
    switch (msg.type) {
      case 'config-get':
        return { type: 'config-result', reqId: msg.reqId, ok: true, config: initialConfig };
      case 'export-config':
        if (options && options.exportResult) return Object.assign({ type: 'export-config-result', reqId: msg.reqId }, options.exportResult);
        return { type: 'export-config-result', reqId: msg.reqId, ok: true, result: {
          ok: true, schemaVersion: 1, exportedAt: '2026-12-24T08:00:00.000Z',
          filename: 'hermes-harness-config-20261224-160000.json',
          text: JSON.stringify({ schemaVersion: 1, exportedAt: '2026-12-24T08:00:00.000Z', generator: 'hermes-harness', config: Object.assign({}, initialConfig, { allowInsecureHttp: false }) }, null, 2) + '\n',
        } };
      case 'preview-import-config':
        if (options && options.importPreview) return Object.assign({ type: 'preview-import-config-result', reqId: msg.reqId }, options.importPreview);
        return { type: 'preview-import-config-result', reqId: msg.reqId, ok: true, result: {
          ok: true, schemaVersion: 1, needsInsecureConfirmation: false, warnings: [],
          config: Object.assign({}, initialConfig, { profile: 'work' }),
          changed: [{ key: 'profile', from: initialConfig.profile, to: 'work' }], changedCount: 1,
        } };
      case 'config-save':
        return { type: 'config-save-result', reqId: msg.reqId, ok: true, config: msg.config, publish, sync: publish.sync };
      case 'provider-list':
        return { type: 'provider-list-result', reqId: msg.reqId, ok: true, result: providerList(msg.profile) };
      case 'profile-list':
        return { type: 'profile-list-result', reqId: msg.reqId, ok: true, result: { ok: true, profiles: [
          { id: 'default', exists: true }, { id: 'cindy', exists: true }, { id: 'work', exists: true },
        ] } };
      case 'model-cache-status':
        return { type: 'model-cache-status-result', reqId: msg.reqId, ok: true, result: empty ? emptyCache : modelCache };
      case 'refresh-model-catalog':
        return { type: 'refresh-model-catalog-result', reqId: msg.reqId, ok: true, result: {
          ok: true,
          models: [
            { id: 'custom:newapi:m1', name: 'm1', description: 'Provider: newapi', efforts: ['low', 'high'] },
            { id: 'custom:newapi:m2', name: 'm2' },
          ],
          status: Object.assign({}, modelCache, { modelCount: 2, fresh: true, refreshing: false }),
        } };
      case 'sync-now':
        return { type: 'sync-now-result', reqId: msg.reqId, ok: true, sync: {
          ok: true, changed: true, providerId: 'newapi', baseUrl: 'http://10.1.1.22:3000/v1',
        } };
      case 'sync-history':
        if (options && Array.isArray(options.syncHistoryEntries)) {
          return { type: 'sync-history-result', reqId: msg.reqId, ok: true, result: { ok: true, entries: options.syncHistoryEntries } };
        }
        return { type: 'sync-history-result', reqId: msg.reqId, ok: true, result: { ok: true, entries: empty ? [] : [
          { at: now.getTime(), ok: true, providerId: 'newapi', profile: 'cindy', scope: 'url', changed: true, changesCount: 2, auto: true },
        ] } };
      case 'clear-sync-history':
        return { type: 'clear-sync-history-result', reqId: msg.reqId, ok: true, result: { ok: true, entries: [] } };
      case 'list-backups':
        return { type: 'list-backups-result', reqId: msg.reqId, ok: true, result: { ok: true, profile: 'cindy', backups: empty ? [] : [
          { name: '20261217-150000-000-abcdef.yaml', profile: 'cindy', size: 120, createdAt: now.getTime() },
        ] } };
      case 'preview-backup':
        if (options && options.previewBackup) return Object.assign({ type: 'preview-backup-result', reqId: msg.reqId }, options.previewBackup);
        return { type: 'preview-backup-result', reqId: msg.reqId, ok: true, result: {
          ok: true, name: msg.name, profile: msg.profile,
          changed: true, lineEndingsOnly: false, added: 2, removed: 1, unchanged: 5,
          preview: ['  model:', '- old_flag: true', '+ new_flag: true', '+ added: 1'],
          previewTruncated: false, truncated: false,
        } };
      case 'restore-backup':
        return { type: 'restore-backup-result', reqId: msg.reqId, ok: true, result: {
          ok: true, restored: msg.name, profile: msg.profile, safetyBackup: '20261217-150001-000-abcdef.yaml',
        } };
      case 'status-refresh':
        return { type: 'status-result', reqId: msg.reqId, ok: true, publish, status: {
          ok: true, mode: 'local', hostLabel: 'TestBook', targetLabel: 'TestBook · cindy',
        } };
      case 'connection-health': {
        healthCallCount += 1;
        const custom = options && typeof options.healthResponseForCall === 'function'
          ? options.healthResponseForCall(healthCallCount, msg) : null;
        return { type: 'connection-health-result', reqId: msg.reqId, ok: true, health: custom || (options && options.health) || {
          ok: true, state: 'healthy', reasonCode: 'all-good', mode: 'local',
          hostLabel: 'TestBook', targetLabel: 'TestBook · cindy',
          components: {
            hermes: { state: 'healthy', found: true },
            profile: { state: 'healthy', exists: true, profile: 'cindy' },
            gateway: { state: 'healthy', probeState: 'running', probed: true },
            modelCache: { state: 'healthy', source: 'local', hasCache: true, fresh: true, modelCount: 3, lastError: null },
            providerSync: { state: 'healthy', ok: true, providerId: 'newapi' },
            updateLock: { state: 'healthy', active: false },
          },
          lastSuccessAt: now.getTime(), nextRefreshAt: now.getTime() + 1800000, lastError: null,
          timings: { versionMs: 120, acpCheckMs: 260, totalMs: 270 },
        } };
      }
      case 'discover-setup':
        return { type: 'discover-setup-result', reqId: msg.reqId, ok: true, result: {
          ok: true, ready: true, mode: 'local', hostLabel: 'TestBook', targetLabel: 'TestBook · cindy',
          configPath: '/tmp/.hermes/profiles/cindy/config.yaml',
          profiles: [{ id: 'default', exists: true }, { id: 'cindy', exists: true }],
          hermes: { path: '/opt/hermes/bin/hermes', source: 'auto', found: true },
          hermesProvider: 'newapi',
          recommended: {
            mode: 'local', profile: 'cindy', hermesPath: '/opt/hermes/bin/hermes',
            cindyProviderId: 'newapi', syncScope: 'url',
          },
          checks: [{ id: 'hermes', ok: true, value: '/opt/hermes/bin/hermes' }, { id: 'profiles', ok: true, value: ['default', 'cindy'], selected: 'cindy' }],
        } };
      case 'test-config':
        return { type: 'test-config-result', reqId: msg.reqId, ok: true, result: (options && options.testResult) || {
          ok: true, mode: (msg.config && msg.config.mode) || 'local',
          checks: [
            { id: 'hermes', ok: true, value: 'v1.2.3' },
            { id: 'profiles', ok: true, value: ['default', 'cindy'], selected: (msg.config && msg.config.profile) || 'cindy' },
            { id: 'acp', ok: true, value: 'Hermes ACP check OK' },
            { id: 'modelDiscovery', ok: true, value: '3 models' },
          ],
        } };
      case 'sync-preview':
        return { type: 'sync-preview-result', reqId: msg.reqId, ok: true, preview: {
          ok: true, changed: true, providerId: msg.providerId || 'newapi', auto: !msg.providerId,
          profile: msg.profile, scope: msg.syncScope, warnings: [],
          changes: [
            { kind: 'baseUrl', path: 'providers.newapi.base_url', from: 'http://old/v1', to: 'http://new/v1' },
            { kind: 'models', path: 'providers.newapi.models', added: ['m1'], removed: ['old'], kept: ['m2'] },
          ],
        } };
      case 'env-probe': {
        if (msg.config && msg.config.mode === 'ssh') {
          return { type: 'env-probe-result', reqId: msg.reqId, ok: true, probe: {
            ok: true, mode: 'ssh', target: 'root@10.1.1.55', home: '/home/tester', version: 'v1.2.3',
            profiles: ['default', 'work', 'other'], remoteWorkspace: { supported: true },
            checks: [
              { id: 'home', ok: true, value: '/home/tester' },
              { id: 'hermes', ok: true, value: 'v1.2.3' },
              { id: 'profiles', ok: true, value: ['default', 'work', 'other'], selected: msg.config.sshProfile || 'default' },
              { id: 'acp', ok: true, value: 'Hermes ACP check OK' },
            ],
          } };
        }
        return { type: 'env-probe-result', reqId: msg.reqId, ok: true, probe: {
          ok: true, mode: 'local', target: 'profile cindy', version: 'v1.2.3',
          checks: [
            { id: 'hermes', ok: true, value: 'v1.2.3' },
            { id: 'profiles', ok: true, value: ['default', 'cindy', 'work'], selected: 'cindy' },
          ],
          remoteWorkspace: { supported: true },
        } };
      }
      case 'run-diagnostics':
        return { type: 'run-diagnostics-result', reqId: msg.reqId, ok: true, diagnostics: {
          ok: true, mode: 'local', pluginVersion: '1.14.0', remoteWorkspace: { supported: true },
          checks: [
            { id: 'mcp', ok: true, value: 'dedupe + max 16' },
            { id: 'modelDiscovery', ok: true, value: '3 models' },
          ],
          suggestions: [{ code: 'model-discovery', checkId: 'modelDiscovery', severity: 'warning', message: 'Refresh models' }],
          report: 'Hermes Harness diagnostics\npluginVersion: 1.14.0\nmode: local\n',
        } };
      case 'diagnostics-history':
        return { type: 'diagnostics-history-result', reqId: msg.reqId, ok: true, result: { ok: true, entries: empty ? [] : [
          { at: now.getTime(), ok: false, mode: 'local', pluginVersion: '1.14.0', issueCount: 2, suggestionCount: 1, error: 'invalid-profile', report: 'Hermes Harness diagnostics\npluginVersion: 1.14.0\nmode: local\nhistory: true\n' },
        ] } };
      case 'clear-diagnostics-history':
        return { type: 'clear-diagnostics-history-result', reqId: msg.reqId, ok: true, result: { ok: true, entries: [] } };
      case 'health-history':
        if (healthHistoryCleared) return { type: 'health-history-result', reqId: msg.reqId, ok: true, result: { ok: true, entries: [] } };
        if (options && options.healthHistory) return Object.assign({ type: 'health-history-result', reqId: msg.reqId }, options.healthHistory);
        return { type: 'health-history-result', reqId: msg.reqId, ok: true, result: { ok: true, entries: (options && Array.isArray(options.healthHistoryEntries)) ? options.healthHistoryEntries : [
          { at: now.getTime() - 60000, state: 'degraded', reasonCode: 'provider-drift', mode: 'local', targetLabel: 'TestBook · cindy', failureCount: 0, lastError: 'provider-drift' },
        ] } };
      case 'export-support-bundle':
        if (options && options.exportSupportBundle) return Object.assign({ type: 'export-support-bundle-result', reqId: msg.reqId }, options.exportSupportBundle);
        return { type: 'export-support-bundle-result', reqId: msg.reqId, ok: true, result: {
          ok: true,
          filename: 'hermes-harness-support-20261230-101112.json',
          truncated: false,
          text: JSON.stringify({ schemaVersion: 1, generator: 'hermes-harness' }),
        } };
      case 'clear-health-history':
        if (options && options.clearHealthHistory) return Object.assign({ type: 'clear-health-history-result', reqId: msg.reqId }, options.clearHealthHistory);
        healthHistoryCleared = true;
        return { type: 'clear-health-history-result', reqId: msg.reqId, ok: true, result: { ok: true, entries: [] } };
      default:
        return { type: msg.type + '-result', reqId: msg.reqId, ok: false, error: 'unknown' };
    }
  }

  class FakeBroadcastChannel {
    constructor(name) { this.name = name; FakeBroadcastChannel.instances.push(this); }
    postMessage(msg) {
      requests.push(msg);
      const reply = responseFor(msg);
      postedResponses.push(reply);
      const delay = msg.type === 'connection-health' && options && Array.isArray(options.healthDelayQueue) && options.healthDelayQueue.length
        ? options.healthDelayQueue.shift() : 0;
      if (delay > 0) {
        setTimeout(() => {
          if (typeof this.onmessage === 'function') this.onmessage({ data: reply });
        }, delay);
        return;
      }
      queueMicrotask(() => {
        if (typeof this.onmessage === 'function') this.onmessage({ data: reply });
      });
    }
  }
  FakeBroadcastChannel.instances = [];

  const documentListeners = {};
  const windowListeners = {};
  function addListener(map, type, fn) {
    if (typeof fn !== 'function') return;
    if (!map[type]) map[type] = [];
    map[type].push(fn);
  }
  function dispatchListeners(map, type) {
    for (const fn of map[type] || []) fn({ type });
  }
  const document = {
    documentElement: { lang: '' },
    visibilityState: 'visible',
    body,
    getElementById(id) { return elements[id] || null; },
    createElement(tag) {
      const el = new FakeElement('', tag);
      if (String(tag).toLowerCase() === 'a') el._onClick = (a) => downloads.push({ href: a.href, download: a.download, style: a.style });
      return el;
    },
    execCommand() { return true; },
    addEventListener(type, fn) { addListener(documentListeners, type, fn); },
    removeEventListener(type, fn) {
      if (!documentListeners[type]) return;
      documentListeners[type] = documentListeners[type].filter((item) => item !== fn);
    },
    dispatch(type) { dispatchListeners(documentListeners, type); },
  };
  const window = {
    addEventListener(type, fn) { addListener(windowListeners, type, fn); },
    removeEventListener(type, fn) {
      if (!windowListeners[type]) return;
      windowListeners[type] = windowListeners[type].filter((item) => item !== fn);
    },
    dispatch(type) { dispatchListeners(windowListeners, type); },
  };

  const fetchCalls = [];
  const navigator = {
    clipboard: { async writeText(text) { copied.push(text); } },
  };
  class FakeBlob {
    constructor(parts, options) {
      this.parts = parts;
      this.type = options && options.type;
      blobs.push(this);
    }
  }
  const URLMock = {
    createObjectURL(blob) { return 'blob:hermes-test-' + (blobs.indexOf(blob) + 1); },
    revokeObjectURL() {},
  };
  const fetch = async (url, options) => {
    fetchCalls.push({ url, options: options || {} });
    if (url === '/app-context') {
      return { ok: true, status: 200, async json() { return { context: { locale: hostLocale } }; } };
    }
    if (url === '/secrets' && (!options || !options.method || options.method === 'GET')) {
      return { ok: true, status: 200, async json() { return [{ key: 'hermes_api_token', saved: true, tail: 'abcd' }]; } };
    }
    if (url === '/secrets/hermes_api_token' && options && options.method === 'PUT') {
      if (failTypes.has('secrets-put')) return { ok: false, status: 500, async json() { return { ok: false }; } };
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    }
    if (url === '/harnesses/open-settings') {
      return options && options.method === 'POST'
        ? { ok: true, status: 200, async text() { return ''; } }
        : { ok: false, status: 405, async text() { return ''; } };
    }
    return { ok: true, status: 200, async json() { return {}; }, async text() { return ''; } };
  };

  const context = {
    document, window, navigator, fetch, BroadcastChannel: FakeBroadcastChannel, Blob: FakeBlob, URL: URLMock,
    console, setTimeout, clearTimeout, Date, JSON, Promise,
  };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'settings.js'), 'utf8'), context, { filename: 'settings.js' });

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms || 30));
  async function waitFor(predicate, label) {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await wait(10);
    }
    throw new Error('timed out waiting for ' + (label || 'condition'));
  }

  return { elements, requests, postedResponses, downloads, copied, blobs, fetchCalls, wait, waitFor, context, document, window };
}

test('settings page initializes and performs provider, preview, probe and diagnostics actions', async () => {
  const h = buildSettingsHarness();
  const { elements, requests, waitFor } = h;

  await waitFor(() => requests.some((r) => r.type === 'provider-list') && elements['cindy-provider'].options.length >= 3, 'initial provider load');
  assert.equal(h.elements['status-badge'].textContent.includes('3'), true);
  assert.equal(h.elements['sync-status'].textContent.includes('newapi'), true);
  assert.equal(h.elements['model-cache-status'].textContent.includes('3'), true);
  assert.equal(h.elements['model-cache-status'].getAttribute('data-tone'), 'success');
  assert.match(h.elements['cindy-provider'].options[0].textContent, /newapi/);
  assert.equal(h.elements['cindy-provider'].value, 'newapi');
  assert.equal(h.elements['token-status'].textContent.includes('abcd'), true);

  // Changing the unsaved profile sends the new profile to provider-list and updates auto-match tags.
  h.elements['profile'].value = 'work';
  await h.elements['profile'].dispatch('change');
  await waitFor(() => requests.some((r) => r.type === 'provider-list' && r.profile === 'work'), 'profile provider reload');
  await waitFor(() => h.elements['cindy-provider'].options.some((o) => /api-b/.test(o.textContent)), 'auto-match update');
  assert.equal(h.elements['cindy-provider'].value, 'newapi');

  // A configured provider missing from the new list shows a warning while keeping its value.
  h.elements['profile'].value = 'cindy';
  h.elements['cindy-provider'].value = 'removed-provider';
  h.elements['ssh-profile'].value = '';
  const missing = await h.elements['profile'].dispatch('change');
  void missing;
  await waitFor(() => h.elements['provider-hint'].hidden === false && h.elements['provider-hint'].textContent.includes('removed-provider'), 'missing provider hint');
  assert.equal(h.elements['provider-hint'].getAttribute('data-tone'), 'warning');
  assert.equal(h.elements['cindy-provider'].value, 'removed-provider');

  // Restore selected provider, change scope, preview sync.
  h.elements['cindy-provider'].value = 'newapi';
  h.elements['sync-scope'].value = 'url+models';
  await h.elements['sync-preview-btn'].click();
  const previewReq = requests.find((r) => r.type === 'sync-preview');
  assert.ok(previewReq);
  assert.equal(previewReq.providerId, 'newapi');
  assert.equal(previewReq.profile, 'cindy');
  assert.equal(previewReq.syncScope, 'url+models');
  assert.equal(h.elements['sync-preview'].hidden, false);
  assert.match(h.elements['sync-preview'].textContent, /providers\.newapi\.models/);
  assert.match(h.elements['sync-preview'].textContent, /m1/);
  assert.equal(h.elements['sync-preview'].getAttribute('data-tone'), 'success');

  // Save settings via the real click handler.
  await h.elements['save'].click();
  const saveReq = requests.find((r) => r.type === 'config-save');
  assert.ok(saveReq);
  assert.equal(saveReq.config.syncScope, 'url+models');
  assert.equal(saveReq.config.profile, 'cindy');
  assert.match(h.elements['message'].textContent, /已保存/);

  // Probe environment.
  await h.elements['probe-btn'].click();
  assert.equal(h.elements['probe-result'].hidden, false);
  assert.match(h.elements['probe-result'].textContent, /\[OK\]/);
  assert.equal(h.elements['probe-result'].getAttribute('data-tone'), 'success');

  // Diagnostics + copy + save report download.
  await h.elements['diagnostics-btn'].click();
  assert.equal(h.elements['diagnostics-result'].hidden, false);
  assert.match(h.elements['diagnostics-result'].textContent, /1\.14\.0/);
  assert.match(h.elements['diagnostics-result'].textContent, /修复建议/);
  assert.match(h.elements['diagnostics-result'].textContent, /确认 Hermes 供应商已配置聊天模型/);
  assert.match(h.elements['diagnostics-history'].textContent, /invalid-profile/);
  assert.equal(h.elements['copy-report-btn'].hidden, false);
  assert.equal(h.elements['save-report-btn'].hidden, false);
  await h.elements['copy-report-btn'].click();
  assert.equal(h.copied.length, 1);
  assert.match(h.copied[0], /Hermes Harness diagnostics/);
  await h.elements['save-report-btn'].click();
  assert.equal(h.downloads.length, 1);
  assert.match(h.downloads[0].download, /^hermes-harness-diagnostics-\d{8}-\d{6}\.txt$/);
  assert.equal(h.downloads[0].href, 'blob:hermes-test-1');
  assert.match(h.blobs[0].parts.join(''), /Hermes Harness diagnostics/);
  assert.equal(h.elements['message'].getAttribute('data-tone'), 'success');

  // Open a stored diagnostics history report and reuse copy/save actions.
  const historyRow = h.elements['diagnostics-history-list'].children[0];
  assert.ok(historyRow);
  const viewBtn = historyRow.children.find((c) => c.tagName === 'BUTTON');
  assert.ok(viewBtn);
  assert.equal(viewBtn.textContent, '查看报告');
  await viewBtn.click();
  assert.equal(h.elements['diagnostics-history-detail'].hidden, false);
  assert.match(h.elements['diagnostics-history-detail'].textContent, /history: true/);
  assert.equal(viewBtn.textContent, '收起报告');
  await h.elements['copy-report-btn'].click();
  assert.equal(h.copied.length, 2);
  assert.match(h.copied[1], /history: true/);
  await viewBtn.click();
  assert.equal(h.elements['diagnostics-history-detail'].hidden, true);
  assert.equal(viewBtn.textContent, '查看报告');

  // Manual model catalog refresh bypasses TTL and renders the model list.
  await h.elements['refresh-models-btn'].click();
  const refreshReq = requests.find((r) => r.type === 'refresh-model-catalog');
  assert.ok(refreshReq);
  assert.equal(refreshReq.config.profile, 'cindy');
  assert.match(h.elements['message'].textContent, /模型列表已刷新/);
  assert.equal(h.elements['model-list'].hidden, false);
  assert.match(h.elements['model-list'].textContent, /m1/);
  assert.match(h.elements['model-list'].textContent, /low, high/);
  assert.equal(h.elements['model-list'].textContent.includes('m2'), true);

  // Sync now runs an immediate sync and refreshes history/backups.
  await h.elements['sync-now-btn'].click();
  assert.ok(requests.some((r) => r.type === 'sync-now'));
  assert.match(h.elements['message'].textContent, /同步完成/);
  assert.match(h.elements['sync-status'].textContent, /newapi/);
  assert.equal(h.elements['sync-history'].textContent.includes('newapi'), true);
  assert.equal(h.elements['backup-list'].children.length, 1);

  // Backup restore requires a second confirming click.
  const backupRow = h.elements['backup-list'].children[0];
  const backupButtons = backupRow.children.filter((c) => c.tagName === 'BUTTON');
  assert.equal(backupButtons.length, 2);
  const previewBtn = backupButtons[0];
  const restoreBtn = backupButtons[1];
  assert.equal(previewBtn.textContent, '预览差异');
  await previewBtn.click();
  assert.equal(h.elements['backup-preview'].hidden, false);
  assert.match(h.elements['backup-preview'].textContent, /新增 2 行 · 删除 1 行 · 未变 5 行/);
  assert.match(h.elements['backup-preview'].textContent, /\+ new_flag: true/);
  assert.ok(requests.some((r) => r.type === 'preview-backup'));
  assert.ok(restoreBtn);
  await restoreBtn.click();
  assert.equal(restoreBtn.textContent, '确认恢复');
  assert.equal(requests.some((r) => r.type === 'restore-backup'), false);
  const healthBeforeRestore = requests.filter((r) => r.type === 'connection-health').length;
  await restoreBtn.click();
  await waitFor(() => requests.some((r) => r.type === 'restore-backup'), 'restore request');
  await waitFor(() => requests.filter((r) => r.type === 'connection-health').length > healthBeforeRestore, 'health refresh after restore');
  const restoreReq = requests.find((r) => r.type === 'restore-backup');
  assert.equal(restoreReq.name, '20261217-150000-000-abcdef.yaml');
  assert.equal(restoreReq.profile, 'cindy');
  assert.match(h.elements['message'].textContent, /已恢复上次备份/);

  // Clear diagnostics history.
  await h.elements['clear-diagnostics-history-btn'].click();
  await waitFor(() => requests.some((r) => r.type === 'clear-diagnostics-history'), 'clear diagnostics history');
  assert.match(h.elements['message'].textContent, /已清空体检历史/);

  // Clear sync history.
  await h.elements['clear-history-btn'].click();
  await waitFor(() => requests.some((r) => r.type === 'clear-sync-history'), 'clear history');
  assert.match(h.elements['message'].textContent, /已清空同步历史/);

  // Refresh re-runs status refresh and reloads provider/cache state.
  const beforeRefresh = requests.filter((r) => r.type === 'status-refresh').length;
  await h.elements['refresh'].click();
  assert.ok(requests.filter((r) => r.type === 'status-refresh').length > beforeRefresh);
  assert.match(h.elements['message'].textContent, /已重新检测/);
});

test('settings page quick setup detects local Hermes, applies recommendations, saves and tests', async () => {
  const h = buildSettingsHarness();
  const { elements, requests, waitFor } = h;
  await waitFor(() => requests.some((r) => r.type === 'status-refresh'), 'initial status refresh');
  await waitFor(() => elements['identity-summary'].hidden === false, 'identity summary');
  assert.match(elements['identity-summary'].textContent, /TestBook · cindy/);
  assert.match(elements['identity-summary'].textContent, /newapi/);
  assert.match(fs.readFileSync(path.join(ROOT, 'settings.html'), 'utf8'), /<details class="advanced" id="local-advanced">/);

  await elements['detect-setup-btn'].click();
  await waitFor(() => requests.some((r) => r.type === 'discover-setup'), 'discover setup');
  assert.equal(elements['setup-summary'].hidden, false);
  assert.match(elements['setup-summary'].textContent, /\/opt\/hermes\/bin\/hermes/);
  assert.match(elements['setup-summary'].textContent, /cindy/);
  assert.equal(elements['setup-status'].hidden, false);
  assert.equal(elements['setup-status'].getAttribute('data-tone'), 'success');
  assert.equal(elements['use-recommended-btn'].disabled, false);

  elements['hermes-path'].value = '/wrong/path';
  await elements['use-recommended-btn'].click();
  await waitFor(() => requests.some((r) => r.type === 'test-config'), 'test config before save');
  await waitFor(() => requests.some((r) => r.type === 'config-save'), 'save after successful test');
  const testReq = requests.find((r) => r.type === 'test-config');
  assert.equal(testReq.config.mode, 'local');
  assert.equal(testReq.config.profile, 'cindy');
  assert.equal(testReq.config.hermesPath, '/opt/hermes/bin/hermes');
  assert.equal(testReq.config.syncScope, 'url');
  const saveReq = requests.find((r) => r.type === 'config-save');
  assert.equal(saveReq.config.hermesPath, '/opt/hermes/bin/hermes');
  assert.equal(elements['test-result'].hidden, false);
  assert.equal(elements['test-result'].getAttribute('data-tone'), 'success');
  assert.match(elements['test-result'].textContent, /连接测试通过/);
  assert.match(elements['message'].textContent, /连接测试通过并已保存/);
});

test('settings page save-and-test preserves inputs and skips saving on failure', async () => {
  const h = buildSettingsHarness({
    config: { mode: 'local', profile: 'cindy', hermesPath: 'C:/custom/hermes' },
    testResult: {
      ok: false, mode: 'local', error: 'no-models-discovered',
      checks: [{ id: 'modelDiscovery', ok: false, error: 'no-models-discovered' }],
      suggestions: [{ code: 'model-discovery', message: 'Check Hermes models' }],
    },
  });
  const { elements, requests, waitFor } = h;
  await waitFor(() => requests.some((r) => r.type === 'provider-list'), 'init');
  const beforeSaves = requests.filter((r) => r.type === 'config-save').length;
  await elements['save-test-btn'].click();
  await waitFor(() => requests.some((r) => r.type === 'test-config'), 'test config');
  assert.equal(requests.filter((r) => r.type === 'config-save').length, beforeSaves);
  assert.equal(elements['hermes-path'].value, 'C:/custom/hermes');
  assert.equal(elements['test-result'].hidden, false);
  assert.equal(elements['test-result'].getAttribute('data-tone'), 'error');
  assert.match(elements['test-result'].textContent, /模型发现|modelDiscovery/);
  assert.match(elements['test-result'].textContent, /确认 Hermes 供应商/);
  assert.match(elements['message'].textContent, /尚未保存/);

  // Maintenance shortcuts invoke the existing connection actions.
  const beforeProbe = requests.filter((r) => r.type === 'env-probe').length;
  await elements['maint-probe-btn'].click();
  await waitFor(() => requests.filter((r) => r.type === 'env-probe').length > beforeProbe, 'maintenance probe');
  const beforePreview = requests.filter((r) => r.type === 'sync-preview').length;
  await elements['maint-preview-sync-btn'].click();
  await waitFor(() => requests.filter((r) => r.type === 'sync-preview').length > beforePreview, 'maintenance preview');
  const beforeModels = requests.filter((r) => r.type === 'refresh-model-catalog').length;
  await elements['maint-refresh-models-btn'].click();
  await waitFor(() => requests.filter((r) => r.type === 'refresh-model-catalog').length > beforeModels, 'maintenance models');
  const beforeBackups = requests.filter((r) => r.type === 'list-backups').length;
  await elements['maint-backups-btn'].click();
  await waitFor(() => requests.filter((r) => r.type === 'list-backups').length > beforeBackups, 'maintenance backups');
});

test('settings page renders connection health summary and refreshes it with a forced status check', async () => {
  const h = buildSettingsHarness();
  const { elements, requests, waitFor } = h;
  await waitFor(() => requests.some((r) => r.type === 'connection-health'), 'initial health load');
  await waitFor(() => elements['health-state'].textContent === '正常', 'healthy badge');
  assert.equal(elements['health-state'].getAttribute('data-tone'), 'success');
  assert.match(elements['health-summary'].textContent, /当前连接正常/);
  assert.match(elements['health-components'].textContent, /Gateway: 正常/);
  assert.match(elements['health-components'].textContent, /模型缓存: 正常/);
  assert.match(elements['health-times'].textContent, /上次成功/);
  assert.match(elements['health-times'].textContent, /下次自动刷新/);
  const before = requests.filter((r) => r.type === 'connection-health').length;
  await elements['refresh-health-btn'].click();
  await waitFor(() => requests.filter((r) => r.type === 'connection-health').length > before, 'manual health refresh');
  const last = requests.filter((r) => r.type === 'connection-health').pop();
  assert.equal(last.refresh, true);
});

test('settings page shows blocked update-lock connection health', async () => {
  const h = buildSettingsHarness({
    health: {
      ok: true, state: 'blocked', reasonCode: 'update-in-progress', mode: 'local',
      hostLabel: 'TestBook', targetLabel: 'TestBook · cindy',
      components: {
        hermes: { state: 'blocked', found: true, errorCode: 'hermes-update-in-progress' },
        profile: { state: 'healthy', exists: true },
        gateway: { state: 'unknown' },
        modelCache: { state: 'healthy', modelCount: 2, fresh: true },
        providerSync: { state: 'unknown' },
        updateLock: { state: 'blocked', active: true },
      },
      lastSuccessAt: Date.now() - 60000, nextRefreshAt: null, lastError: 'hermes-update-in-progress',
    },
  });
  const { elements, requests, waitFor } = h;
  await waitFor(() => requests.some((r) => r.type === 'connection-health'), 'health load');
  await waitFor(() => elements['health-state'].textContent === '不可用', 'blocked badge');
  assert.equal(elements['health-state'].getAttribute('data-tone'), 'error');
  assert.match(elements['health-summary'].textContent, /Hermes 正在更新/);
  assert.match(elements['health-components'].textContent, /更新锁: 不可用/);
  assert.match(elements['health-times'].textContent, /Hermes 正在更新/);
});

test('settings page HTTP mode validates plaintext confirmation and saves vault token without leaking it', async () => {
  const h = buildSettingsHarness();
  const { elements, requests, fetchCalls, waitFor } = h;
  await waitFor(() => requests.some((r) => r.type === 'provider-list'), 'init');

  elements['mode'].value = 'http';
  await elements['mode'].dispatch('change');
  assert.equal(elements['http-section'].hidden, false);
  assert.equal(elements['local-section'].hidden, true);
  elements['base-url'].value = 'http://10.1.1.55:8642';
  await elements['base-url'].dispatch('input');
  assert.equal(elements['insecure-warning'].hidden, false);

  // Plain HTTP without confirmation is rejected before fetch/config-save.
  await elements['save'].click();
  assert.match(elements['message'].textContent, /明文 HTTP/);
  assert.equal(requests.some((r) => r.type === 'config-save' && r.config.mode === 'http'), false);

  elements['allow-insecure'].checked = true;
  elements['api-token'].value = 'vault-secret-token';
  await elements['save'].click();
  const tokenPut = fetchCalls.find((c) => c.url === '/secrets/hermes_api_token' && c.options.method === 'PUT');
  assert.ok(tokenPut);
  assert.match(tokenPut.options.body, /vault-secret-token/);
  const saveReq = requests.filter((r) => r.type === 'config-save').pop();
  assert.ok(saveReq);
  assert.equal(saveReq.config.mode, 'http');
  assert.equal(saveReq.config.baseUrl, 'http://10.1.1.55:8642');
  assert.equal(saveReq.config.allowInsecureHttp, true);
  assert.ok(!JSON.stringify(saveReq).includes('vault-secret-token'), 'token must not be sent to config-save');
  assert.equal(elements['api-token'].value, '');
});


test('settings page follows host /app-context locale and falls back to English', async () => {
  const ja = buildSettingsHarness({ locale: 'ja' });
  await ja.waitFor(() => ja.requests.some((r) => r.type === 'provider-list'), 'ja init');
  assert.equal(ja.context.document.documentElement.lang, 'ja');
  assert.match(ja.elements['mode'].options[0].textContent, /ローカル/);
  assert.ok(ja.fetchCalls.some((c) => c.url === '/app-context'));

  const fallback = buildSettingsHarness({ locale: 'fr' });
  await fallback.waitFor(() => fallback.requests.some((r) => r.type === 'provider-list'), 'fallback init');
  assert.equal(fallback.context.document.documentElement.lang, 'en');
  assert.match(fallback.elements['mode'].options[0].textContent, /local/i);
});


test('settings page covers SSH mode fields, profile discovery, open-models and empty states', async () => {
  const ssh = buildSettingsHarness({
    config: { mode: 'ssh', sshHost: 'root@10.1.1.55', sshProfile: 'work', sshCwd: '/srv/project' },
  });
  await ssh.waitFor(() => ssh.requests.some((r) => r.type === 'provider-list'), 'ssh init');
  assert.equal(ssh.elements['ssh-section'].hidden, false);
  assert.equal(ssh.elements['local-section'].hidden, true);
  assert.equal(ssh.elements['ssh-host'].value, 'root@10.1.1.55');
  assert.equal(ssh.elements['ssh-cwd'].value, '/srv/project');
  assert.equal(ssh.elements['ssh-profile'].value, 'work');

  await ssh.elements['probe-btn'].click();
  assert.equal(ssh.elements['ssh-profile'].options.some((o) => o.value === 'other'), true);
  assert.equal(ssh.elements['ssh-profile'].value, 'work');
  assert.match(ssh.elements['probe-result'].textContent, /\[OK\]/);

  await ssh.elements['save'].click();
  const saved = ssh.requests.find((r) => r.type === 'config-save');
  assert.ok(saved);
  assert.equal(saved.config.mode, 'ssh');
  assert.equal(saved.config.sshHost, 'root@10.1.1.55');
  assert.equal(saved.config.sshProfile, 'work');

  await ssh.waitFor(() => ssh.elements['open-models'].hidden === false, 'open models button');
  await ssh.elements['open-models'].click();
  assert.ok(ssh.fetchCalls.some((c) => c.url === '/harnesses/open-settings' && c.options.method === 'POST'));

  const empty = buildSettingsHarness({ empty: true, config: { mode: 'local' } });
  await empty.waitFor(() => empty.requests.some((r) => r.type === 'diagnostics-history') && empty.requests.some((r) => r.type === 'list-backups'), 'empty init');
  assert.match(empty.elements['sync-history'].textContent, /暂无同步历史/);
  assert.match(empty.elements['backup-list'].textContent, /暂无配置备份/);
  assert.match(empty.elements['diagnostics-history'].textContent, /暂无体检历史/);
  assert.match(empty.elements['model-cache-status'].textContent, /暂无缓存/);
  assert.equal(empty.elements['diagnostics-history-list'].children.length, 0);
});

test('settings page renders failure states for actions, provider load, config load and vault save', async () => {
  const failAll = buildSettingsHarness({
    fail: ['provider-list', 'model-cache-status', 'sync-history', 'list-backups', 'diagnostics-history',
      'sync-preview', 'env-probe', 'run-diagnostics', 'sync-now', 'refresh-model-catalog',
      'clear-sync-history', 'clear-diagnostics-history', 'clear-sync-history', 'list-backups',
      'connection-health', 'discover-setup'],
  });
  await failAll.waitFor(() => failAll.requests.some((r) => r.type === 'provider-list') && failAll.elements['model-cache-status'].getAttribute('data-tone') === 'error', 'failure init');
  await failAll.waitFor(() => failAll.elements['health-state'].getAttribute('data-tone') === 'error', 'health failure state');
  assert.match(failAll.elements['health-summary'].textContent, /连接不可用/);
  await failAll.elements['detect-setup-btn'].click();
  await failAll.waitFor(() => failAll.elements['setup-status'].getAttribute('data-tone') === 'error', 'setup discover failure');
  assert.match(failAll.elements['setup-status'].textContent, /自动探测失败/);
  assert.equal(failAll.elements['use-recommended-btn'].disabled, true);
  assert.equal(failAll.elements['provider-hint'].hidden, false);
  assert.equal(failAll.elements['provider-hint'].getAttribute('data-tone'), 'error');
  assert.match(failAll.elements['backup-list'].textContent, /读取配置备份失败/);

  await failAll.elements['sync-preview-btn'].click();
  assert.equal(failAll.elements['sync-preview'].hidden, false);
  assert.equal(failAll.elements['sync-preview'].getAttribute('data-tone'), 'error');

  await failAll.elements['probe-btn'].click();
  assert.equal(failAll.elements['probe-result'].hidden, false);
  assert.equal(failAll.elements['probe-result'].getAttribute('data-tone'), 'error');

  await failAll.elements['diagnostics-btn'].click();
  assert.equal(failAll.elements['diagnostics-result'].hidden, false);
  assert.equal(failAll.elements['diagnostics-result'].getAttribute('data-tone'), 'error');

  await failAll.elements['refresh-models-btn'].click();
  assert.equal(failAll.elements['message'].getAttribute('data-tone'), 'error');
  await failAll.elements['sync-now-btn'].click();
  assert.equal(failAll.elements['message'].getAttribute('data-tone'), 'error');
  await failAll.elements['clear-diagnostics-history-btn'].click();
  assert.match(failAll.elements['message'].textContent, /清空体检历史失败/);
  await failAll.elements['clear-history-btn'].click();
  assert.match(failAll.elements['message'].textContent, /清空同步历史失败/);

  const loadFail = buildSettingsHarness({ fail: ['config-get'] });
  await loadFail.waitFor(() => loadFail.elements['message'].hidden === false, 'config load failure');
  assert.equal(loadFail.elements['message'].getAttribute('data-tone'), 'error');

  const tokenFail = buildSettingsHarness({
    config: { mode: 'http', baseUrl: 'https://example.test/v1' },
    fail: ['secrets-put'],
  });
  await tokenFail.waitFor(() => tokenFail.requests.some((r) => r.type === 'provider-list'), 'token failure init');
  tokenFail.elements['api-token'].value = 'new-secret-token';
  await tokenFail.elements['save'].click();
  assert.equal(tokenFail.elements['message'].getAttribute('data-tone'), 'error');
  assert.equal(tokenFail.requests.some((r) => r.type === 'config-save'), false);
  assert.ok(!JSON.stringify(tokenFail.requests).includes('new-secret-token'));
  assert.equal(tokenFail.fetchCalls.filter((c) => c.url === '/secrets/hermes_api_token').length, 1);
  assert.ok(!JSON.stringify(tokenFail.fetchCalls.filter((c) => c.url !== '/secrets/hermes_api_token')).includes('new-secret-token'));
});

test('settings page shows provider drift and triggers sync from connection health', async () => {
  const h = buildSettingsHarness({
    health: {
      ok: true, state: 'degraded', reasonCode: 'provider-drift', mode: 'local',
      hostLabel: 'TestBook', targetLabel: 'TestBook · cindy',
      components: {
        hermes: { state: 'healthy', found: true },
        profile: { state: 'healthy', exists: true },
        gateway: { state: 'healthy', status: 'running' },
        modelCache: { state: 'healthy', modelCount: 2, fresh: true },
        providerSync: {
          state: 'drift', ok: true, providerId: 'newapi',
          drift: { kinds: ['baseUrl', 'models', 'defaultModel'], models: { added: 1, removed: 2 } },
        },
        updateLock: { state: 'healthy', active: false },
      },
      lastSuccessAt: Date.now() - 60000, nextRefreshAt: Date.now() + 300000, lastError: null,
    },
  });
  const { elements, requests, waitFor } = h;
  await waitFor(() => requests.some((r) => r.type === 'connection-health'), 'health load');
  await waitFor(() => elements['health-components'].textContent.includes('需同步'), 'drift component');
  assert.equal(elements['health-state'].textContent, '需注意');
  assert.match(elements['health-summary'].textContent, /供应商配置.*不一致/);
  assert.match(elements['health-components'].textContent, /供应商同步: 需同步/);
  assert.match(elements['health-components'].textContent, /base_url/);
  assert.match(elements['health-components'].textContent, /模型清单 \+1\/-2/);
  assert.match(elements['health-components'].textContent, /默认模型/);
  assert.equal(elements['health-sync-btn'].hidden, false);

  const healthBefore = requests.filter((r) => r.type === 'connection-health').length;
  await elements['health-sync-btn'].click();
  await waitFor(() => requests.some((r) => r.type === 'sync-now'), 'sync-now request');
  await waitFor(() => requests.filter((r) => r.type === 'connection-health').length > healthBefore, 'health reload after sync');
  assert.equal(elements['message'].getAttribute('data-tone'), 'success');
});

test('settings page exports redacted config, previews import warnings and applies to form only', async () => {
  const h = buildSettingsHarness({
    importPreview: {
      ok: true,
      result: {
        ok: true, schemaVersion: 1, needsInsecureConfirmation: true, changedCount: 2,
        config: Object.assign({}, { mode: 'local', profile: 'work', hermesPath: '', cindyProviderId: 'newapi', syncScope: 'url+models', sshHost: '', sshCwd: '', sshPort: '', sshIdentityFile: '', sshProxyJump: '', sshHermesPath: '', sshExtraArgs: '', sshProfile: '', baseUrl: '', allowInsecureHttp: false }),
        changed: [
          { key: 'profile', from: 'cindy', to: 'work' },
          { key: 'syncScope', from: 'url', to: 'url+models' },
        ],
        warnings: ['profile-config-missing', 'insecure-http-confirmation-required'],
      },
    },
  });
  const { elements, requests, downloads, blobs, waitFor } = h;
  await waitFor(() => requests.some((r) => r.type === 'provider-list'), 'init');

  elements['api-token'].value = 'secret-must-not-export';
  await elements['export-config-btn'].click();
  await waitFor(() => downloads.length === 1, 'config export download');
  assert.match(downloads[0].download, /^hermes-harness-config-\d{8}-\d{6}\.json$/);
  assert.equal(downloads[0].href, 'blob:hermes-test-1');
  assert.match(blobs[blobs.length - 1].parts.join(''), /"schemaVersion": 1/);
  assert.ok(!blobs[blobs.length - 1].parts.join('').includes('secret-must-not-export'));
  const exportReq = requests.find((r) => r.type === 'export-config');
  assert.ok(exportReq);
  assert.ok(!JSON.stringify(exportReq).includes('secret-must-not-export'));
  assert.equal(elements['message'].getAttribute('data-tone'), 'success');

  await elements['import-preview-btn'].click();
  assert.match(elements['message'].textContent, /请先选择配置文件/);

  elements['import-config-file'].files = [{ size: 220, text: async () => '{"schemaVersion":1}' }];
  await elements['import-preview-btn'].click();
  await waitFor(() => elements['import-preview'].hidden === false, 'import preview');
  assert.equal(elements['import-apply-btn'].hidden, false);
  assert.match(elements['import-preview'].textContent, /导入预览/);
  assert.match(elements['import-preview'].textContent, /profile: cindy -> work/);
  assert.match(elements['import-preview'].textContent, /syncScope: url -> url\+models/);
  assert.match(elements['import-preview'].textContent, /profile 在当前机器不存在/);
  assert.match(elements['import-preview'].textContent, /明文 HTTP/);
  assert.equal(elements['import-preview'].getAttribute('data-tone'), 'success');

  const savesBefore = requests.filter((r) => r.type === 'config-save').length;
  await elements['import-apply-btn'].click();
  assert.equal(elements['profile'].value, 'work');
  assert.equal(elements['sync-scope'].value, 'url+models');
  assert.match(elements['message'].textContent, /已填入表单/);
  assert.equal(elements['import-apply-btn'].hidden, true);
  assert.equal(requests.filter((r) => r.type === 'config-save').length, savesBefore);
});

test('settings page requires a fresh token and risk confirmation after importing plaintext HTTP', async () => {
  const imported = {
    mode: 'http', profile: 'work', hermesPath: '', cindyProviderId: '', syncScope: 'url',
    sshHost: '', sshCwd: '', sshPort: '', sshIdentityFile: '', sshProxyJump: '', sshHermesPath: '',
    sshExtraArgs: '', sshProfile: '', baseUrl: 'http://bridge.example:8642', allowInsecureHttp: false,
  };
  const h = buildSettingsHarness({
    importPreview: {
      ok: true,
      result: {
        ok: true, schemaVersion: 1, needsInsecureConfirmation: true, changedCount: 2,
        config: imported,
        changed: [
          { key: 'mode', from: 'local', to: 'http' },
          { key: 'baseUrl', from: '', to: 'http://bridge.example:8642' },
        ],
        warnings: ['insecure-http-confirmation-required'],
      },
    },
  });
  const { elements, requests, waitFor } = h;
  await waitFor(() => requests.some((r) => r.type === 'provider-list'), 'init');
  elements['import-config-file'].files = [{ size: 200, text: async () => '{"schemaVersion":1}' }];
  await elements['import-preview-btn'].click();
  await waitFor(() => elements['import-preview'].hidden === false, 'import preview');
  await elements['import-apply-btn'].click();
  assert.equal(elements['mode'].value, 'http');
  assert.equal(elements['base-url'].value, 'http://bridge.example:8642');
  assert.equal(elements['allow-insecure'].checked, false);
  assert.equal(elements['insecure-warning'].hidden, false);
  assert.equal(elements['api-token'].value, '');

  elements['allow-insecure'].checked = true;
  await elements['save'].click();
  assert.match(elements['message'].textContent, /导入 HTTP 配置后需重新填写 API Token/);
  assert.equal(requests.some((r) => r.type === 'config-save'), false);

  elements['api-token'].value = 'fresh-vault-token';
  await elements['save'].click();
  await waitFor(() => requests.some((r) => r.type === 'config-save'), 'http save');
  const saved = requests.find((r) => r.type === 'config-save');
  assert.equal(saved.config.mode, 'http');
  assert.equal(saved.config.allowInsecureHttp, true);
  assert.ok(!JSON.stringify(saved).includes('fresh-vault-token'));
  assert.equal(elements['message'].getAttribute('data-tone'), 'success');
});

test('settings page reports export and import preview failures', async () => {
  const h = buildSettingsHarness({
    fail: ['export-config'],
    importPreview: { ok: true, result: { ok: false, error: 'unsupported-config-version', structuredError: { code: 'unsupported-config-version', suggestion: 'config-import-fix' } } },
  });
  const { elements, requests, waitFor } = h;
  await waitFor(() => requests.some((r) => r.type === 'provider-list'), 'init');
  await elements['export-config-btn'].click();
  assert.equal(elements['message'].getAttribute('data-tone'), 'error');
  assert.match(elements['message'].textContent, /导出配置失败/);

  elements['import-config-file'].files = [{ size: 100, text: async () => '{"schemaVersion":99}' }];
  await elements['import-preview-btn'].click();
  await waitFor(() => elements['import-preview'].hidden === false, 'import failure preview');
  assert.equal(elements['import-apply-btn'].hidden, true);
  assert.equal(elements['import-preview'].getAttribute('data-tone'), 'error');
  assert.match(elements['import-preview'].textContent, /配置文件版本不受支持/);
  assert.match(elements['import-preview'].textContent, /请检查配置文件格式/);
});

test('settings page renders all four host locales without missing strings', async () => {
  const cases = [['zh-CN', /本机/], ['en', /Local/], ['ja', /ローカル/], ['ko', /로컬/]];
  for (const [locale, label] of cases) {
    const h = buildSettingsHarness({ locale });
    await h.waitFor(() => h.requests.some((r) => r.type === 'provider-list'), locale + ' init');
    assert.equal(h.context.document.documentElement.lang, locale);
    assert.match(h.elements['mode'].options[0].textContent, label);
    for (const id of ['save', 'refresh', 'probe-btn', 'diagnostics-btn', 'sync-now-btn', 'refresh-models-btn', 'clear-history-btn', 'clear-diagnostics-history-btn']) {
      assert.ok(h.elements[id].textContent.trim().length > 0, locale + ' empty label for ' + id);
    }
  }
});

test('settings page renders health history and clears it, surfacing failures', async () => {
  const entries = [
    { at: Date.now() - 120000, state: 'blocked', reasonCode: 'gateway-stopped', mode: 'local', targetLabel: 'TestBook · cindy', failureCount: 2 },
    { at: Date.now() - 60000, state: 'degraded', reasonCode: 'provider-drift', mode: 'local', targetLabel: 'TestBook · cindy', failureCount: 0 },
  ];
  const h = buildSettingsHarness({ healthHistoryEntries: entries });
  const { elements, requests, waitFor } = h;
  await waitFor(() => requests.some((r) => r.type === 'health-history'), 'history load');
  await waitFor(() => elements['health-history'].hidden === false && elements['health-history'].textContent.includes('连续失败 2'), 'history rendered');
  assert.match(elements['health-history'].textContent, /gateway-stopped/);
  assert.match(elements['health-history'].textContent, /provider-drift/);
  assert.match(elements['health-history'].textContent, /TestBook · cindy/);
  await elements['clear-health-history-btn'].click();
  await waitFor(() => requests.some((r) => r.type === 'clear-health-history'), 'clear request');
  await waitFor(() => elements['health-history'].textContent.includes('暂无健康变化记录'), 'history empty after clear');
  assert.match(elements['message'].textContent, /健康历史已清空/);

  const fail = buildSettingsHarness({ fail: ['health-history', 'clear-health-history'] });
  await fail.waitFor(() => fail.elements['health-history'].hidden === false && fail.elements['health-history'].getAttribute('data-tone') === 'error', 'history load failure');
  assert.match(fail.elements['health-history'].textContent, /读取健康历史失败/);
  await fail.elements['clear-health-history-btn'].click();
  assert.equal(fail.elements['message'].getAttribute('data-tone'), 'error');
  assert.match(fail.elements['message'].textContent, /清空健康历史失败/);
});

test('settings page exposes safe health actions and hides local-only actions in SSH mode', async () => {
  const smoke = (state, reason, mode, actions, extraComponents) => ({
    ok: true, state, reasonCode: reason, mode, hostLabel: 'TestBook', targetLabel: 'TestBook · work',
    actions,
    components: Object.assign({
      hermes: { state: 'healthy', found: true },
      profile: { state: 'healthy', exists: true, profile: 'work' },
      gateway: { state: 'healthy', probeState: 'running', probed: true },
      modelCache: { state: 'healthy', source: 'local', hasCache: true, fresh: true, modelCount: 2, lastError: null },
      providerSync: { state: 'healthy', ok: true, providerId: 'acme' },
      updateLock: { state: 'healthy', active: false },
    }, extraComponents || {}),
    lastSuccessAt: Date.now() - 60000, nextRefreshAt: Date.now() + 300000, lastError: null,
  });
  const blocked = buildSettingsHarness({
    health: smoke('blocked', 'profile-missing', 'local', ['detect-setup', 'run-diagnostics'], { profile: { state: 'blocked', exists: false, profile: 'work' } }),
  });
  await blocked.waitFor(() => blocked.requests.some((r) => r.type === 'connection-health') && blocked.elements['health-state'].textContent === '不可用', 'blocked health');
  assert.equal(blocked.elements['health-sync-btn'].hidden, true);
  assert.equal(blocked.elements['health-refresh-models-btn'].hidden, true);
  assert.equal(blocked.elements['health-detect-setup-btn'].hidden, false);
  assert.equal(blocked.elements['health-diagnostics-btn'].hidden, false);
  await blocked.elements['health-detect-setup-btn'].click();
  assert.ok(blocked.requests.some((r) => r.type === 'discover-setup'));
  await blocked.elements['health-diagnostics-btn'].click();
  assert.ok(blocked.requests.some((r) => r.type === 'run-diagnostics'));

  const stale = buildSettingsHarness({
    health: smoke('degraded', 'model-cache-stale', 'ssh', ['refresh-models', 'run-diagnostics'], { modelCache: { state: 'degraded', source: 'ssh', hasCache: true, fresh: false, modelCount: 2, lastError: null } }),
  });
  await stale.waitFor(() => stale.requests.some((r) => r.type === 'connection-health') && stale.elements['health-state'].textContent === '需注意', 'stale ssh health');
  assert.equal(stale.elements['health-sync-btn'].hidden, true);
  assert.equal(stale.elements['health-detect-setup-btn'].hidden, true);
  assert.equal(stale.elements['health-refresh-models-btn'].hidden, false);
  assert.equal(stale.elements['health-diagnostics-btn'].hidden, false);
  await stale.elements['health-refresh-models-btn'].click();
  assert.ok(stale.requests.some((r) => r.type === 'refresh-model-catalog'));
});

test('settings page previews truncated backup diff and surfaces preview errors', async () => {
  const h = buildSettingsHarness({
    previewBackup: {
      ok: true,
      result: {
        ok: true, name: '20261217-150000-000-abcdef.yaml', profile: 'cindy',
        changed: true, lineEndingsOnly: false, added: 120, removed: 80, unchanged: 3,
        preview: ['+ [REDACTED]', '- old: [REDACTED]'], previewTruncated: true, truncated: true,
      },
    },
  });
  const { elements, waitFor } = h;
  await waitFor(() => elements['backup-list'].children.length === 1, 'backups loaded');
  const previewBtn = elements['backup-list'].children[0].children.find((c) => c.tagName === 'BUTTON' && c.textContent === '预览差异');
  assert.ok(previewBtn);
  await previewBtn.click();
  await waitFor(() => elements['backup-preview'].hidden === false, 'preview rendered');
  assert.equal(elements['backup-preview'].getAttribute('data-tone'), 'success');
  assert.match(elements['backup-preview'].textContent, /仅比较前 500 行/);
  assert.match(elements['backup-preview'].textContent, /仅显示前 80 行/);
  assert.match(elements['backup-preview'].textContent, /\+ \[REDACTED\]/);

  const bad = buildSettingsHarness({
    previewBackup: { ok: true, result: { ok: false, error: 'backup-not-found' } },
  });
  await bad.waitFor(() => bad.elements['backup-list'].children.length === 1, 'bad backups loaded');
  const badPreviewBtn = bad.elements['backup-list'].children[0].children.find((c) => c.tagName === 'BUTTON' && c.textContent === '预览差异');
  await badPreviewBtn.click();
  await bad.waitFor(() => bad.elements['backup-preview'].hidden === false, 'error preview rendered');
  assert.equal(bad.elements['backup-preview'].getAttribute('data-tone'), 'error');
  assert.match(bad.elements['backup-preview'].textContent, /预览备份差异失败/);
});

test('settings page refreshes health on visibility/focus, dedupes in-flight requests and ignores stale responses', async () => {
  const opts = {};
  const h = buildSettingsHarness(opts);
  await h.waitFor(() => h.requests.some((r) => r.type === 'connection-health') && h.elements['health-state'].textContent === '正常', 'initial health');
  const initialCount = h.requests.filter((r) => r.type === 'connection-health').length;
  h.document.visibilityState = 'hidden';
  h.document.dispatch('visibilitychange');
  await h.wait(30);
  assert.equal(h.requests.filter((r) => r.type === 'connection-health').length, initialCount);
  h.document.visibilityState = 'visible';
  h.document.dispatch('visibilitychange');
  await h.waitFor(() => h.requests.filter((r) => r.type === 'connection-health').length > initialCount, 'visible refresh');
  await h.wait(20);
  const afterVisible = h.requests.filter((r) => r.type === 'connection-health').length;
  h.window.dispatch('focus');
  await h.waitFor(() => h.requests.filter((r) => r.type === 'connection-health').length > afterVisible, 'focus refresh');

  const opts2 = { healthDelayQueue: [] };
  const h2 = buildSettingsHarness(opts2);
  await h2.waitFor(() => h2.elements['health-state'].textContent === '正常', 'delayed initial health');
  opts2.healthDelayQueue = [50];
  const beforeFocus = h2.requests.filter((r) => r.type === 'connection-health').length;
  h2.window.dispatch('focus');
  h2.window.dispatch('focus');
  assert.equal(h2.requests.filter((r) => r.type === 'connection-health').length, beforeFocus + 1, 'in-flight non-force refresh must be shared');
  await h2.wait(80);
  assert.equal(h2.requests.filter((r) => r.type === 'connection-health').length, beforeFocus + 1);

  const makeHealth = (state, reason, extra) => Object.assign({
    ok: true, state, reasonCode: reason, mode: 'local', hostLabel: 'TestBook', targetLabel: 'TestBook · work', actions: [],
    components: {
      hermes: { state: 'healthy', found: true },
      profile: { state: 'healthy', exists: true, profile: 'work' },
      gateway: { state: 'healthy', probeState: 'running', probed: true },
      modelCache: { state: 'healthy', source: 'local', hasCache: true, fresh: true, modelCount: 2, lastError: null },
      providerSync: { state: 'healthy', ok: true, providerId: 'acme' },
      updateLock: { state: 'healthy', active: false },
    },
    lastSuccessAt: Date.now() - 1000, nextRefreshAt: Date.now() + 300000, lastError: null,
  }, extra || {});
  let phase = 0;
  const opts3 = {
    healthDelayQueue: [],
    healthResponseForCall: (call) => {
      if (phase === 0 || call === 1) return makeHealth('healthy', 'all-good');
      if (call === 2) return makeHealth('degraded', 'provider-drift');
      if (call === 3) return makeHealth('blocked', 'update-in-progress', { components: {
        hermes: { state: 'healthy', found: true },
        profile: { state: 'healthy', exists: true, profile: 'work' },
        gateway: { state: 'unknown' },
        modelCache: { state: 'healthy', source: 'local', hasCache: true, fresh: true, modelCount: 2 },
        providerSync: { state: 'healthy', ok: true },
        updateLock: { state: 'blocked', active: true },
      } });
      return makeHealth('healthy', 'all-good');
    },
  };
  const h3 = buildSettingsHarness(opts3);
  await h3.waitFor(() => h3.elements['health-state'].textContent === '正常', 'ordered initial health');
  phase = 1;
  opts3.healthDelayQueue = [80, 10];
  await h3.elements['refresh-health-btn'].click();
  await h3.wait(5);
  await h3.elements['refresh-health-btn'].click();
  await h3.waitFor(() => h3.elements['health-state'].textContent === '不可用', 'latest response rendered');
  await h3.wait(110);
  assert.equal(h3.elements['health-state'].textContent, '不可用', 'older response must not overwrite the newest health state');
});


test('settings page renders merged sync history repeat counts and changes', async () => {
  const now = Date.now();
  const h = buildSettingsHarness({ syncHistoryEntries: [
    { at: now, firstAt: now - 600000, lastAt: now, ok: true, providerId: 'newapi', profile: 'cindy', scope: 'url', changed: false, changesCount: 0, repeatCount: 5 },
    { at: now - 700000, ok: true, providerId: 'newapi', profile: 'cindy', scope: 'url', changed: true, changesCount: 2 },
  ] });
  await h.waitFor(() => h.elements['sync-history'].textContent.includes('连续 5 次'), 'merged sync history');
  const text = h.elements['sync-history'].textContent;
  assert.match(text, /无变更/);
  assert.match(text, /连续 5 次/);
  assert.match(text, /已变更/);
  assert.match(text, /newapi/);
});

test('settings page exports support bundle and handles failure state', async () => {
  const h = buildSettingsHarness();
  await h.waitFor(() => h.elements['export-support-bundle-btn'].textContent === '导出支持包', 'support bundle button');
  await h.elements['export-support-bundle-btn'].click();
  await h.waitFor(() => h.elements['message'].textContent.includes('支持包已导出'), 'support bundle exported');
  assert.ok(h.requests.some((r) => r.type === 'export-support-bundle'));
  assert.equal(h.elements['export-support-bundle-btn'].disabled, false);

  const failed = buildSettingsHarness({
    exportSupportBundle: { ok: false, error: 'worker-failed' },
  });
  await failed.waitFor(() => failed.elements['export-support-bundle-btn'].textContent === '导出支持包', 'support bundle button failed');
  await failed.elements['export-support-bundle-btn'].click();
  await failed.waitFor(() => failed.elements['message'].textContent.includes('导出支持包失败'), 'support bundle failed message');
  assert.equal(failed.elements['export-support-bundle-btn'].disabled, false);
});
