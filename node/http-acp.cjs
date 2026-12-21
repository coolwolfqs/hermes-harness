'use strict';

/**
 * ACP server backed by a remote Hermes HTTP API server.
 *
 * All remote requests go through the plugin worker's loopback bridge, which owns the
 * remote base URL and API token in memory. This process only reads the bridge port and
 * a local random bridge token from the runtime file.
 */

const fs = require('node:fs');
const readline = require('node:readline');
const { runtimeFilePath, readConfig } = require('./config.cjs');
const { catalogFromPayload, decodeModelId } = require('./model-catalog.cjs');
const modelCache = require('./model-cache.cjs');

const MAX_SSE_BUFFER_BYTES = 1024 * 1024;

function short(text, max) {
  const s = String(text == null ? '' : text).trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function readRuntime() {
  const file = runtimeFilePath();
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error('Hermes HTTP bridge is not ready. Enable the plugin and save the HTTP API settings first.');
  }
  if (!data || !Number.isInteger(data.port) || data.port < 1 || data.port > 65535
      || typeof data.token !== 'string' || data.token.length < 8) {
    throw new Error('Hermes HTTP bridge runtime file is invalid. Re-save the plugin settings.');
  }
  return data;
}

function combineSignals(signals) {
  const list = signals.filter(Boolean);
  if (!list.length) return undefined;
  if (list.length === 1) return list[0];
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(list);
  const controller = new AbortController();
  for (const signal of list) {
    if (signal.aborted) { controller.abort(signal.reason); break; }
    signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true });
  }
  return controller.signal;
}

async function bridgeFetch(path, init, options) {
  const rt = readRuntime();
  const headers = Object.assign({}, init && init.headers, { 'x-cindy-hermes-bridge': rt.token });
  const externalSignal = init && init.signal;
  const timeoutMs = (options && typeof options.timeoutMs === 'number') ? options.timeoutMs : 30000;
  const timeoutSignal = timeoutMs > 0 && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : null;
  const signal = combineSignals([externalSignal, timeoutSignal]);
  const requestInit = Object.assign({}, init, { headers });
  if (signal) requestInit.signal = signal;
  try {
    return await fetch('http://127.0.0.1:' + rt.port + path, requestInit);
  } catch (e) {
    if (externalSignal && externalSignal.aborted) throw e;
    if (timeoutSignal && timeoutSignal.aborted) {
      const err = new Error('Hermes HTTP bridge request timed out after ' + timeoutMs + 'ms');
      err.code = 'ETIMEDOUT';
      throw err;
    }
    throw new Error('Hermes HTTP bridge request failed: ' + short((e && e.message) || e, 200));
  }
}

function redactRemoteMessage(text) {
  return String(text == null ? '' : text)
    .replace(/Bearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/((?:api[_-]?key|token|secret|password|authorization)["'\s:=]+)([^\s"']+)/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)[^@\s/]+@/gi, '$1[REDACTED]@');
}

async function responseError(res) {
  let text = '';
  try { text = await res.text(); } catch { /* ignore */ }
  let message = text;
  try {
    const data = JSON.parse(text);
    message = (data && data.error && (data.error.message || data.error)) || (data && data.message) || text;
  } catch { /* keep raw text */ }
  return new Error('Hermes HTTP API error (HTTP ' + res.status + ')' + (message ? ': ' + redactRemoteMessage(short(message, 300)) : ''));
}

function buildPromptContent(prompt) {
  if (typeof prompt === 'string') return prompt;
  if (!Array.isArray(prompt)) return '';
  const parts = [];
  let hasImage = false;
  for (const block of prompt) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push({ type: 'text', text: block.text });
    } else if (block.type === 'resource_link' || block.type === 'resource') {
      const label = block.name || block.title || block.uri || 'resource';
      parts.push({ type: 'text', text: '[' + label + ']' + (block.uri ? ' ' + block.uri : '') });
    } else if (block.type === 'image') {
      const data = typeof block.data === 'string' ? block.data : '';
      const mimeType = typeof block.mimeType === 'string' && block.mimeType ? block.mimeType : 'image/png';
      if (/^image\//i.test(mimeType) && data) {
        parts.push({ type: 'image_url', image_url: { url: 'data:' + mimeType + ';base64,' + data } });
        hasImage = true;
      } else {
        parts.push({ type: 'text', text: '[image attachment could not be read]' });
      }
    }
  }
  if (hasImage) return parts;
  return parts.map((p) => p.text).filter((t) => t !== undefined).join('\n');
}

function flattenMessageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (!block) continue;
    if (typeof block === 'string') { parts.push(block); continue; }
    if (typeof block.text === 'string') { parts.push(block.text); continue; }
    if (block.type === 'text' && block.content && typeof block.content.text === 'string') parts.push(block.content.text);
  }
  return parts.join('\n').trim();
}

function toolArgsFromCall(call) {
  if (!call || typeof call !== 'object') return undefined;
  if (call.args && typeof call.args === 'object') return call.args;
  if (call.arguments && typeof call.arguments === 'object') return call.arguments;
  if (typeof call.function === 'object' && call.function && typeof call.function.arguments === 'string') {
    try { const parsed = JSON.parse(call.function.arguments); if (parsed && typeof parsed === 'object') return parsed; } catch { /* ignore */ }
  }
  return undefined;
}

function toolKind(name) {
  const n = String(name || '').toLowerCase();
  if (/terminal|shell|exec|command|bash|run_/.test(n)) return 'execute';
  if (/write|edit|patch|create/.test(n)) return 'edit';
  if (/delete|remove/.test(n)) return 'delete';
  if (/read|search|find|list|grep/.test(n)) return 'read';
  if (/fetch|http|web|browse/.test(n)) return 'fetch';
  return 'other';
}

function modeConfigOptions(sessionState, catalog) {
  const options = [{
    id: 'edit_approval_policy',
    name: 'Edits',
    type: 'select',
    category: 'mode',
    currentValue: 'default',
    options: [{ name: 'Default', value: 'default' }],
  }];
  const models = catalog && Array.isArray(catalog.models) ? catalog.models : [];
  if (models.length) {
    const current = sessionState.modelId || catalog.currentId || models[0].id;
    sessionState.modelId = current;
    options.push({
      id: 'model',
      name: 'Model',
      type: 'select',
      category: 'model',
      currentValue: current,
      options: models.map((m) => ({ name: m.name || m.id, value: m.id })),
    });
    const allLevels = ['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
    const activeModel = models.find((m) => m.id === current);
    const supported = activeModel && Array.isArray(activeModel.efforts) ? activeModel.efforts : [];
    const levels = supported.length
      ? ['default'].concat(supported.filter((v) => v !== 'default'))
      : allLevels;
    const effort = sessionState.reasoningEffort || 'default';
    options.push({
      id: 'reasoning_effort',
      name: 'Reasoning effort',
      type: 'select',
      category: 'thought_level',
      currentValue: levels.includes(effort) ? effort : 'default',
      options: levels.map((v) => ({ name: v, value: v })),
    });
  }
  return options;
}

function start() {
  let nextServerId = 0;
  const pendingClientRequests = new Map();
  const sessions = new Map(); // sessionId -> { active, modelId, reasoningEffort }
  let catalogCache = { at: 0, catalog: { models: [], currentId: '', currentModel: '', currentProvider: '' } };

  function fallbackCatalog() {
    try {
      const cfg = readConfig();
      const entry = modelCache.getEntry(cfg);
      if (entry && Array.isArray(entry.models) && entry.models.length) {
        return {
          models: entry.models,
          currentId: entry.models[0].id,
          currentModel: entry.models[0].name || entry.models[0].id,
          currentProvider: '',
        };
      }
    } catch { /* disk cache is optional */ }
    return null;
  }

  async function loadCatalog(force) {
    if (!force && Date.now() - catalogCache.at < 60 * 1000) return catalogCache.catalog;
    try {
      const res = await bridgeFetch('/api/model/options', {
        headers: { accept: 'application/json' },
      }, { timeoutMs: 20000 });
      if (res.ok) {
        const data = await res.json();
        const catalog = catalogFromPayload(data);
        if (catalog.models.length) {
          catalogCache = { at: Date.now(), catalog };
          try { modelCache.recordSuccess(readConfig(), catalog.models); } catch { /* optional */ }
          return catalog;
        }
      }
      return (catalogCache.catalog && catalogCache.catalog.models && catalogCache.catalog.models.length)
        ? catalogCache.catalog
        : (fallbackCatalog() || catalogCache.catalog);
    } catch {
      return (catalogCache.catalog && catalogCache.catalog.models && catalogCache.catalog.models.length)
        ? catalogCache.catalog
        : (fallbackCatalog() || catalogCache.catalog);
    }
  }
  let seq = 0;

  async function replayRemoteHistory(sessionId) {
    try {
      const res = await bridgeFetch('/api/sessions/' + encodeURIComponent(sessionId) + '/messages?order=oldest&limit=500', {
        headers: { accept: 'application/json' },
      }, { timeoutMs: 15000 });
      if (!res.ok) return;
      const data = await res.json().catch(() => ({}));
      const rows = data && Array.isArray(data.data) ? data.data : [];
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        const role = String(row.role || '');
        const text = flattenMessageText(row.content);
        if (role === 'user') {
          if (text) update(sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text } });
        } else if (role === 'assistant') {
          const thought = typeof row.reasoning_content === 'string' ? row.reasoning_content
            : (typeof row.reasoning === 'string' ? row.reasoning : '');
          if (thought) update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: thought } });
          if (text) update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
          const calls = Array.isArray(row.tool_calls) ? row.tool_calls : [];
          for (const call of calls) {
            if (!call || typeof call !== 'object') continue;
            const callId = String(call.id || call.call_id || call.tool_call_id || '').trim();
            if (!callId) continue;
            const name = String(call.name || (call.function && call.function.name) || 'tool').trim() || 'tool';
            update(sessionId, {
              sessionUpdate: 'tool_call',
              toolCallId: callId,
              title: name,
              kind: toolKind(name),
              status: 'in_progress',
              rawInput: toolArgsFromCall(call),
            });
          }
        } else if (role === 'tool') {
          const callId = String(row.tool_call_id || row.toolCallId || '').trim();
          if (!callId) continue;
          const updateParams = { sessionUpdate: 'tool_call_update', toolCallId: callId, status: 'completed' };
          if (text) updateParams.content = [{ type: 'content', content: { type: 'text', text } }];
          update(sessionId, updateParams);
        }
      }
    } catch { /* history replay is best-effort */ }
  }

  function writeMessage(msg) {
    process.stdout.write(JSON.stringify(msg) + '\n');
  }
  function sendNotification(method, params) {
    writeMessage({ jsonrpc: '2.0', method, params });
  }
  function sendClientRequest(method, params, timeoutMs) {
    const id = 'srv-' + (++nextServerId);
    const waitMs = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 5 * 60 * 1000;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!pendingClientRequests.has(id)) return;
        pendingClientRequests.delete(id);
        reject(new Error('Client request timed out: ' + method));
      }, waitMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
      pendingClientRequests.set(id, {
        resolve(value) { clearTimeout(timer); resolve(value); },
        reject(error) { clearTimeout(timer); reject(error); },
      });
      writeMessage({ jsonrpc: '2.0', id, method, params });
    });
  }
  function sendResponse(id, result) {
    if (id !== undefined && id !== null) writeMessage({ jsonrpc: '2.0', id, result: result || {} });
  }
  function sendError(id, code, message) {
    if (id !== undefined && id !== null) writeMessage({ jsonrpc: '2.0', id, error: { code, message } });
  }
  function update(sessionId, payload) {
    sendNotification('session/update', Object.assign({ sessionId }, payload));
  }

  function getSession(sessionId) {
    if (!sessions.has(sessionId)) {
      sessions.set(sessionId, { active: null, modelId: '', reasoningEffort: 'default' });
    }
    return sessions.get(sessionId);
  }

  async function startRemoteSession() {
    const res = await bridgeFetch('/api/sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ source: 'cindy' }),
    }, { timeoutMs: 20000 });
    if (!res.ok) throw await responseError(res);
    const data = await res.json().catch(() => ({}));
    const id = (data && data.session && data.session.id) || (data && data.session_id) || (data && data.id);
    if (!id || typeof id !== 'string') throw new Error('Hermes HTTP API did not return a session id');
    return id;
  }

  async function checkRemoteSession(sessionId) {
    const res = await bridgeFetch('/api/sessions/' + encodeURIComponent(sessionId), {
      headers: { accept: 'application/json' },
    }, { timeoutMs: 15000 });
    if (!res.ok) throw await responseError(res);
    return sessionId;
  }

  async function resolveApproval(sessionId, payload, active) {
    const runId = payload.run_id || (active && active.runId);
    const choices = Array.isArray(payload.choices) && payload.choices.length
      ? payload.choices
      : ['once', 'session', 'deny'];
    const options = [];
    if (choices.includes('once')) options.push({ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' });
    if (choices.includes('session')) options.push({ optionId: 'allow_session', name: 'Allow for session', kind: 'allow_always' });
    if (choices.includes('always')) options.push({ optionId: 'allow_always', name: 'Always allow', kind: 'allow_always' });
    if (choices.includes('deny')) options.push({ optionId: 'reject_once', name: 'Deny', kind: 'reject_once' });
    const toolCallId = payload.request_id || ('approval_' + runId + '_' + (++seq));
    const command = typeof payload.command === 'string' ? payload.command : '';
    const description = typeof payload.description === 'string' ? payload.description : '';
    const title = description || command || 'Hermes approval request';
    const rawInput = {};
    if (command) rawInput.command = command;
    if (description) rawInput.description = description;

    let answer = null;
    if (active && active.cancelled) {
      answer = '';
    } else {
      try {
        const response = await sendClientRequest('session/request_permission', {
          sessionId,
          toolCall: {
            toolCallId,
            title,
            kind: command ? 'execute' : 'other',
            status: 'pending',
            rawInput,
          },
          options,
        }, 5 * 60 * 1000);
        const outcome = response && response.outcome;
        answer = outcome && outcome.outcome === 'selected' ? outcome.optionId : '';
      } catch {
        answer = '';
      }
    }
    let choice = 'deny';
    if (answer === 'allow_once') choice = 'once';
    else if (answer === 'allow_session') choice = 'session';
    else if (answer === 'allow_always') choice = 'always';
    else if (answer === 'reject_once') choice = 'deny';
    if (!runId) return;
    try {
      const body = { choice };
      if (payload.request_id) body.request_id = payload.request_id;
      const res = await bridgeFetch('/v1/runs/' + encodeURIComponent(runId) + '/approval', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      }, { timeoutMs: 15000 });
      if (!res.ok) {
        let text = '';
        try { text = await res.text(); } catch { /* ignore */ }
        console.error('hermes-harness(http): approval submit failed HTTP ' + res.status + ' ' + short(text, 200));
      }
    } catch (e) {
      console.error('hermes-harness(http): approval submit error ' + short((e && e.message) || e, 200));
    }
  }

  function stopRemoteRun(active) {
    if (!active || !active.runId) return;
    bridgeFetch('/v1/runs/' + encodeURIComponent(active.runId) + '/stop', { method: 'POST' }, { timeoutMs: 10000 })
      .catch(() => {});
  }

  async function runPrompt(sessionId, promptContent) {
    const state = getSession(sessionId);
    if (state.active) throw Object.assign(new Error('Session is already running a prompt'), { code: -32000 });
    const controller = new AbortController();
    const active = { controller, cancelled: false, runId: null };
    const streamController = new AbortController();
    let streamTimedOut = false;
    let streamTimedOutStage = '';
    let connectTimer = null;
    let idleTimer = null;
    let reader = null;
    const abortStream = (stage) => {
      if (!streamTimedOut) {
        streamTimedOut = true;
        streamTimedOutStage = stage;
      }
      try { streamController.abort(); } catch { /* ignore */ }
    };
    const clearStreamTimers = () => {
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    };
    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => abortStream('stream'), 120000);
      if (idleTimer && typeof idleTimer.unref === 'function') idleTimer.unref();
    };
    const onCancelSignal = () => { try { streamController.abort(); } catch { /* ignore */ } };
    if (controller.signal.aborted) streamController.abort();
    else controller.signal.addEventListener('abort', onCancelSignal, { once: true });
    state.active = active;

    const toolCalls = new Map(); // tool_name -> [toolCallId]
    const startedTools = new Set();
    let emittedText = '';
    let runStatus = null;
    let runError = null;
    let finalContent = '';

    const emitChunk = (text) => {
      if (!text) return;
      emittedText += text;
      update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
    };

    const emitThought = (text) => {
      if (!text) return;
      update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } });
    };

    const handleEvent = async (eventName, dataText) => {
      let payload = {};
      try { payload = dataText ? JSON.parse(dataText) : {}; } catch { return; }
      if (payload && payload.run_id && !active.runId) {
        active.runId = payload.run_id;
        if (active.cancelled) {
          stopRemoteRun(active);
          try { controller.abort(); } catch { /* ignore */ }
        }
      }
      const name = eventName || (payload && payload.event) || '';
      switch (name) {
        case 'assistant.delta': {
          if (typeof payload.delta === 'string') emitChunk(payload.delta);
          break;
        }
        case 'assistant.commentary': {
          if (!payload.already_streamed && typeof payload.text === 'string') emitChunk(payload.text);
          break;
        }
        case 'tool.started': {
          const toolName = String(payload.tool_name || 'tool');
          const toolCallId = 'tool_' + (++seq) + '_' + toolName;
          const list = toolCalls.get(toolName) || [];
          list.push(toolCallId);
          toolCalls.set(toolName, list);
          startedTools.add(toolCallId);
          const preview = typeof payload.preview === 'string' ? payload.preview : '';
          const rawInput = (payload.args && typeof payload.args === 'object') ? payload.args : (preview ? { preview } : undefined);
          update(sessionId, {
            sessionUpdate: 'tool_call',
            toolCallId,
            title: preview ? (toolName + ': ' + preview) : toolName,
            kind: toolKind(toolName),
            status: 'in_progress',
            rawInput,
          });
          break;
        }
        case 'tool.completed':
        case 'tool.failed': {
          const toolName = String(payload.tool_name || 'tool');
          const list = toolCalls.get(toolName) || [];
          let toolCallId = list.shift();
          if (!toolCallId) {
            toolCallId = 'tool_' + (++seq) + '_' + toolName;
            startedTools.add(toolCallId);
            update(sessionId, {
              sessionUpdate: 'tool_call',
              toolCallId,
              title: toolName,
              kind: toolKind(toolName),
              status: 'in_progress',
            });
          }
          update(sessionId, {
            sessionUpdate: 'tool_call_update',
            toolCallId,
            status: name === 'tool.completed' ? 'completed' : 'failed',
          });
          break;
        }
        case 'approval.request': {
          await resolveApproval(sessionId, payload, active);
          break;
        }
        case 'assistant.thought':
        case 'assistant.thought_delta':
        case 'assistant.reasoning':
        case 'reasoning.delta':
        case 'thinking.delta': {
          const thought = typeof payload.delta === 'string' ? payload.delta
            : (typeof payload.text === 'string' ? payload.text
              : (typeof payload.content === 'string' ? payload.content
                : (typeof payload.reasoning === 'string' ? payload.reasoning : '')));
          if (thought) emitThought(thought);
          break;
        }
        case 'tool.progress':
        case 'tool.updated':
        case 'tool.output': {
          const toolName = String(payload.tool_name || payload.tool || 'tool');
          const list = toolCalls.get(toolName) || [];
          const toolCallId = list.length ? list[list.length - 1] : '';
          if (!toolCallId) break;
          const progress = typeof payload.delta === 'string' ? payload.delta
            : (typeof payload.progress === 'string' ? payload.progress
              : (typeof payload.output === 'string' ? payload.output
                : (typeof payload.text === 'string' ? payload.text : '')));
          const updateParams = {
            sessionUpdate: 'tool_call_update',
            toolCallId,
            status: payload && payload.status === 'failed' ? 'failed' : 'in_progress',
          };
          if (progress) {
            updateParams.content = [{ type: 'content', content: { type: 'text', text: String(progress) } }];
          }
          update(sessionId, updateParams);
          break;
        }
        case 'assistant.completed': {
          if (typeof payload.content === 'string' && payload.content) finalContent = payload.content;
          if (!emittedText && finalContent) emitChunk(finalContent);
          break;
        }
        case 'run.completed': {
          runStatus = 'completed';
          if (!emittedText && payload.content) emitChunk(String(payload.content));
          break;
        }
        case 'run.failed': {
          runStatus = 'failed';
          runError = payload.turn_exit_reason || payload.error || 'Hermes run failed';
          break;
        }
        case 'run.cancelled': {
          runStatus = 'cancelled';
          break;
        }
        case 'error': {
          runError = payload.message || 'Hermes HTTP stream error';
          break;
        }
        default:
          break;
      }
    };

    try {
      const requestBody = { message: promptContent };
      const decoded = state.modelId ? decodeModelId(state.modelId) : null;
      if (decoded) {
        requestBody.provider = decoded.provider;
        requestBody.model = decoded.model;
      }
      if (state.reasoningEffort && state.reasoningEffort !== 'default') {
        requestBody.model_options = {
          reasoning: state.reasoningEffort === 'none'
            ? { enabled: false }
            : { enabled: true, effort: state.reasoningEffort },
        };
      }
      connectTimer = setTimeout(() => abortStream('connect'), 30000);
      if (connectTimer && typeof connectTimer.unref === 'function') connectTimer.unref();
      const res = await bridgeFetch('/api/sessions/' + encodeURIComponent(sessionId) + '/chat/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify(requestBody),
        signal: streamController.signal,
      }, { timeoutMs: 0 });
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
      if (!res.ok) throw await responseError(res);
      if (!res.body) throw new Error('Hermes HTTP API returned no response stream');
      resetIdleTimer();

      const decoder = new TextDecoder();
      let buffer = '';
      let firstChunk = true;
      let eventName = '';
      let dataLines = [];
      const dispatch = async () => {
        if (!dataLines.length && !eventName) return;
        const data = dataLines.join('\n');
        const name = eventName;
        eventName = '';
        dataLines = [];
        if (!data && !name) return;
        if (data.trim() === '[DONE]') return;
        try { await handleEvent(name, data); } catch (e) {
          console.error('hermes-harness(http): event handler error ' + short((e && e.message) || e, 200));
        }
      };
      const processLine = async (rawLine) => {
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
        if (line === '') { await dispatch(); return; }
        if (line.startsWith(':')) return;
        if (line.startsWith('event:')) { eventName = line.slice(6).trim(); return; }
        if (line.startsWith('data:')) { dataLines.push(line.slice(5).replace(/^ /, '')); return; }
      };

      reader = res.body.getReader();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        resetIdleTimer();
        if (value && value.length) {
          let text = decoder.decode(value, { stream: true });
          if (firstChunk) { text = text.replace(/^\uFEFF/, ''); firstChunk = false; }
          buffer += text;
          if (Buffer.byteLength(buffer, 'utf8') > MAX_SSE_BUFFER_BYTES) {
            throw Object.assign(new Error('Hermes HTTP SSE event exceeded ' + MAX_SSE_BUFFER_BYTES + ' bytes'), { code: -32000 });
          }
          let idx;
          while ((idx = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 1);
            await processLine(line);
          }
        }
      }
      buffer += decoder.decode();
      if (firstChunk) { buffer = buffer.replace(/^\uFEFF/, ''); firstChunk = false; }
      if (buffer) {
        for (const line of buffer.split('\n')) await processLine(line);
      }
      await dispatch();

      if (active.cancelled || runStatus === 'cancelled') return { stopReason: 'cancelled' };
      if (runError || runStatus === 'failed') {
        throw Object.assign(new Error(String(runError || 'Hermes run failed')), { code: -32000 });
      }
      return { stopReason: 'end_turn' };
    } catch (e) {
      if (active.cancelled) return { stopReason: 'cancelled' };
      if (streamTimedOut) {
        const phase = streamTimedOutStage === 'connect' ? 'connect/headers' : 'stream idle';
        throw Object.assign(new Error('Hermes HTTP ' + phase + ' timed out'), { code: -32000 });
      }
      if (e && e.name === 'AbortError') return { stopReason: 'cancelled' };
      throw e;
    } finally {
      clearStreamTimers();
      if (active.cancelTimer) { clearTimeout(active.cancelTimer); active.cancelTimer = null; }
      controller.signal.removeEventListener('abort', onCancelSignal);
      if (reader) {
        try { const p = reader.cancel(); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch { /* ignore */ }
        try { reader.releaseLock(); } catch { /* ignore */ }
      }
      if (state.active === active) state.active = null;
      if (active.runId) active.runId = null;
    }
  }

  async function probeRemoteCapabilities() {
    const defaults = {
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: true },
        sessionCapabilities: {
          fork: {},
          list: {},
          resume: {},
        },
      },
      agentInfo: { name: 'hermes-agent-http', version: '1.0.0' },
    };
    try {
      const res = await bridgeFetch('/v1/capabilities', { method: 'GET' }, { timeoutMs: 3000 });
      if (!res || !res.ok) return defaults;
      const body = await res.json();
      if (!body || typeof body !== 'object') return defaults;
      const remoteCaps = (body.agentCapabilities && typeof body.agentCapabilities === 'object')
        ? body.agentCapabilities : body;
      if (typeof remoteCaps.loadSession === 'boolean') {
        defaults.agentCapabilities.loadSession = remoteCaps.loadSession;
      }
      if (remoteCaps.promptCapabilities && typeof remoteCaps.promptCapabilities === 'object') {
        defaults.agentCapabilities.promptCapabilities = Object.assign(
          {},
          defaults.agentCapabilities.promptCapabilities,
          remoteCaps.promptCapabilities,
        );
      }
      if (remoteCaps.sessionCapabilities && typeof remoteCaps.sessionCapabilities === 'object') {
        const sc = {};
        for (const key of ['close', 'fork', 'list', 'resume']) {
          if (key === 'close' && !(key in remoteCaps.sessionCapabilities)) continue;
          if (remoteCaps.sessionCapabilities[key] === false) continue;
          sc[key] = (remoteCaps.sessionCapabilities[key] && typeof remoteCaps.sessionCapabilities[key] === 'object')
            ? remoteCaps.sessionCapabilities[key] : {};
        }
        defaults.agentCapabilities.sessionCapabilities = sc;
      }
      if (typeof body.version === 'string' && body.version.trim()) {
        defaults.agentInfo.version = body.version.trim().slice(0, 64);
      }
    } catch {
      /* fallback to conservative defaults */
    }
    return defaults;
  }

  async function handleRequest(method, params, msg) {
    switch (method) {
      case 'initialize': {
        const probed = await probeRemoteCapabilities();
        return {
          protocolVersion: (params && typeof params.protocolVersion === 'number') ? params.protocolVersion : 1,
          agentCapabilities: probed.agentCapabilities,
          authMethods: [],
          agentInfo: probed.agentInfo,
        };
      }
      case 'session/new': {
        const sessionId = await startRemoteSession();
        const state = getSession(sessionId);
        const catalog = await loadCatalog();
        if (!state.modelId) state.modelId = catalog.currentId || '';
        return { sessionId, configOptions: modeConfigOptions(state, catalog) };
      }
      case 'session/load':
      case 'session/resume': {
        const sessionId = params && params.sessionId;
        if (!sessionId) throw Object.assign(new Error('Missing sessionId'), { code: -32602 });
        await checkRemoteSession(sessionId);
        const state = getSession(sessionId);
        const catalog = await loadCatalog();
        if (!state.modelId) state.modelId = catalog.currentId || '';
        await replayRemoteHistory(sessionId);
        return { sessionId, configOptions: modeConfigOptions(state, catalog) };
      }
      case 'session/list': {
        const cursor = params && typeof params.cursor === 'string' ? params.cursor.trim() : '';
        if (cursor && !/^\d+$/.test(cursor)) return { sessions: [] };
        const offset = cursor ? Number(cursor) : 0;
        const res = await bridgeFetch('/api/sessions?limit=51&offset=' + offset, {
          headers: { accept: 'application/json' },
        }, { timeoutMs: 15000 });
        if (!res.ok) throw await responseError(res);
        const data = await res.json().catch(() => ({}));
        const rows = data && Array.isArray(data.data) ? data.data : [];
        const page = rows.slice(0, 50);
        const sessions = page.map((row) => {
          const id = row && (row.id || row.session_id);
          if (!id || typeof id !== 'string') return null;
          const updated = row.last_active || row.updated_at || row.updatedAt;
          return {
            sessionId: id,
            cwd: typeof row.cwd === 'string' ? row.cwd : '',
            title: typeof row.title === 'string' ? row.title : null,
            updatedAt: updated === undefined || updated === null ? null : String(updated),
          };
        }).filter(Boolean);
        const out = { sessions };
        if (rows.length > 50) out.nextCursor = String(offset + 50);
        return out;
      }
      case 'session/fork': {
        const sourceId = params && params.sessionId;
        if (!sourceId || typeof sourceId !== 'string') throw Object.assign(new Error('Missing sessionId'), { code: -32602 });
        const res = await bridgeFetch('/api/sessions/' + encodeURIComponent(sourceId) + '/fork', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({}),
        }, { timeoutMs: 20000 });
        if (!res.ok) throw await responseError(res);
        const data = await res.json().catch(() => ({}));
        const forkId = (data && data.session && data.session.id) || (data && (data.session_id || data.id));
        if (!forkId || typeof forkId !== 'string') throw new Error('Hermes HTTP API did not return a forked session id');
        const sourceState = sessions.get(sourceId);
        const state = getSession(forkId);
        if (sourceState) {
          state.modelId = sourceState.modelId || '';
          state.reasoningEffort = sourceState.reasoningEffort || 'default';
        }
        const catalog = await loadCatalog();
        if (!state.modelId) state.modelId = catalog.currentId || '';
        return { sessionId: forkId, configOptions: modeConfigOptions(state, catalog) };
      }
      case 'session/set_mode': {
        return {};
      }
      case 'session/set_config_option': {
        const sessionId = params && params.sessionId;
        const configId = params && params.configId;
        const value = params && params.value;
        if (!sessionId) throw Object.assign(new Error('Missing sessionId'), { code: -32602 });
        const state = getSession(sessionId);
        if (configId === 'model' && typeof value === 'string') state.modelId = value;
        else if (configId === 'reasoning_effort' && typeof value === 'string') state.reasoningEffort = value || 'default';
        else if (configId === 'edit_approval_policy') { /* HTTP API mode currently exposes only the default mode. */ }
        const catalog = await loadCatalog();
        return { configOptions: modeConfigOptions(state, catalog) };
      }
      case 'session/set_model': {
        const sessionId = params && params.sessionId;
        const modelId = params && (params.modelId || params.model);
        if (sessionId && typeof modelId === 'string') getSession(sessionId).modelId = modelId;
        return {};
      }
      case 'session/prompt': {
        const sessionId = params && params.sessionId;
        if (!sessionId) throw Object.assign(new Error('Missing sessionId'), { code: -32602 });
        const content = buildPromptContent(params && params.prompt);
        const visible = typeof content === 'string'
          ? content.trim().length > 0
          : (Array.isArray(content) && content.some((p) => p.type === 'image_url' || (p.type === 'text' && p.text.trim())));
        if (!visible) throw Object.assign(new Error('Empty prompt'), { code: -32602 });
        return await runPrompt(sessionId, content);
      }
      default:
        throw Object.assign(new Error('Method not found: ' + method), { code: -32601 });
    }
  }

  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { sendError(null, -32700, 'Parse error'); return; }
    // Responses to server -> client requests (e.g. session/request_permission).
    if (msg && msg.method === undefined && msg.id !== undefined && pendingClientRequests.has(msg.id)) {
      const waiter = pendingClientRequests.get(msg.id);
      pendingClientRequests.delete(msg.id);
      if (msg.error) waiter.reject(new Error(msg.error.message || 'client request failed'));
      else waiter.resolve(msg.result || {});
      return;
    }
    if (!msg || msg.method === undefined) return;
    const isNotification = msg.id === undefined || msg.id === null;
    if (msg.method === 'session/cancel') {
      const sessionId = msg.params && msg.params.sessionId;
      const state = sessionId ? sessions.get(sessionId) : null;
      if (state && state.active) {
        const active = state.active;
        active.cancelled = true;
        if (active.runId) {
          stopRemoteRun(active);
          try { active.controller.abort(); } catch { /* ignore */ }
        } else if (!active.cancelTimer) {
          // Give an in-flight run.started event a short chance to reveal run_id so
          // the remote run can be stopped; otherwise abort the stream anyway.
          active.cancelTimer = setTimeout(() => {
            active.cancelTimer = null;
            if (!active.runId) {
              try { active.controller.abort(); } catch { /* ignore */ }
            }
          }, 1000);
          if (active.cancelTimer && typeof active.cancelTimer.unref === 'function') active.cancelTimer.unref();
        }
      }
      return;
    }
    if (isNotification) return;
    Promise.resolve()
      .then(() => handleRequest(msg.method, msg.params || {}, msg))
      .then((result) => sendResponse(msg.id, result))
      .catch((e) => {
        const code = (e && typeof e.code === 'number') ? e.code : -32000;
        const message = short((e && e.message) || e, 500);
        console.error('hermes-harness(http): ' + msg.method + ' failed: ' + message);
        sendError(msg.id, code, message);
      });
  });
  rl.on('close', () => {
    for (const state of sessions.values()) {
      if (state.active) {
        state.active.cancelled = true;
        try { state.active.controller.abort(); } catch { /* ignore */ }
      }
    }
    for (const waiter of pendingClientRequests.values()) waiter.reject(new Error('client closed'));
    pendingClientRequests.clear();
    process.exit(0);
  });
}

module.exports = { start };
