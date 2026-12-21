'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const HTTP_ACP = path.resolve(__dirname, '..', 'node', 'http-acp.cjs');

function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

function runAcp(runtimeFile, requests) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', 'require(' + JSON.stringify(HTTP_ACP) + ').start()'], {
      env: Object.assign({}, process.env, { HERMES_HARNESS_RUNTIME: runtimeFile }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out = [];
    let buf = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('http-acp test timeout; stderr=' + stderr));
    }, 10000);
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.stdout.on('data', (d) => {
      buf += d.toString();
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        try { out.push(JSON.parse(line)); } catch { /* ignore */ }
      }
      const needIds = requests.filter((r) => r.id !== undefined).map((r) => r.id);
      if (needIds.every((id) => out.some((m) => m.id === id))) {
        clearTimeout(timer);
        child.kill();
        resolve(out);
      }
    });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    for (const req of requests) {
      child.stdin.write(JSON.stringify(req) + '\n');
    }
  });
}

test('HTTP ACP initialize probes /v1/capabilities and falls back cleanly on errors', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-m3-caps-'));
  const rt = path.join(dir, 'runtime.json');
  let mode = 'custom';
  const mock = await startMockServer((req, res) => {
    if (req.url === '/v1/capabilities') {
      if (mode === 'custom') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          version: '1.0.8',
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: false },
            sessionCapabilities: { close: {}, fork: {}, list: false, resume: {} },
          },
        }));
      } else {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'not found' } }));
      }
      return;
    }
    res.writeHead(404);
    res.end();
  });
  fs.writeFileSync(rt, JSON.stringify({ port: mock.port, token: 'test-token-12345' }));
  try {
    const customMsgs = await runAcp(rt, [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } },
    ]);
    const custom = customMsgs.find((m) => m.id === 1).result;
    assert.equal(custom.agentInfo.version, '1.0.8');
    assert.equal(custom.agentCapabilities.promptCapabilities.image, false);
    assert.deepEqual(Object.keys(custom.agentCapabilities.sessionCapabilities).sort(), ['close', 'fork', 'resume']);

    mode = 'missing';
    const fallbackMsgs = await runAcp(rt, [
      { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: 1 } },
    ]);
    const fallback = fallbackMsgs.find((m) => m.id === 2).result;
    assert.equal(fallback.agentInfo.version, '1.0.0');
    assert.equal(fallback.agentCapabilities.promptCapabilities.image, true);
    assert.deepEqual(Object.keys(fallback.agentCapabilities.sessionCapabilities).sort(), ['fork', 'list', 'resume']);
  } finally {
    mock.server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTP ACP SSE ignores unknown events and malformed payloads without breaking turns', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-m3-sse-'));
  const rt = path.join(dir, 'runtime.json');
  const mock = await startMockServer((req, res) => {
    if (req.url === '/v1/capabilities') {
      res.writeHead(404); res.end(); return;
    }
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'gpt-test' }] }));
      return;
    }
    if (req.url === '/api/sessions' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ session_id: 's1' }));
      return;
    }
    if (req.url === '/api/sessions/s1/chat/stream' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': keepalive\n\n');
      res.write('event: future.unknown\ndata: {"foo":"bar"}\n\n');
      res.write('event: assistant.delta\ndata: {not-json\n\n');
      res.write('event: assistant.delta\ndata: {"delta":"hello "}\n\n');
      res.write('event: assistant.delta\ndata: {"delta":"world"}\n\n');
      // Deliberately end stream without run.completed to verify graceful fallback.
      res.end();
      return;
    }
    res.writeHead(404); res.end();
  });
  fs.writeFileSync(rt, JSON.stringify({ port: mock.port, token: 'test-token-12345' }));
  try {
    const msgs = await runAcp(rt, [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } },
      { jsonrpc: '2.0', id: 2, method: 'session/new', params: {} },
      { jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] } },
    ]);
    const promptRes = msgs.find((m) => m.id === 3).result;
    assert.equal(promptRes.stopReason, 'end_turn');
    const chunks = msgs
      .filter((m) => m.method === 'session/update' && m.params && m.params.sessionUpdate === 'agent_message_chunk')
      .map((m) => m.params.content.text)
      .join('');
    assert.equal(chunks, 'hello world');
  } finally {
    mock.server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
