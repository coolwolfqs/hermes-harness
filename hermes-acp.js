// Cindy harness entry.
// Local mode (default) runs `hermes -p <profile> acp` on this computer.
// SSH mode runs `hermes acp` on a LAN node over SSH.
// HTTP mode speaks ACP to this process and forwards model turns to a remote Hermes
// HTTP API server through the plugin worker's loopback bridge (baseUrl + token).
// Remote workspace is supported for local and SSH execution; guest workspace is refused.
const { spawnProcess } = require('./node/process.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { readConfig, findHermes } = require('./node/config.cjs');
const { prepareRemoteWorkspace, isAllowedRemoteTool } = require('./node/remote-workspace.cjs');
const ssh = require('./node/ssh.cjs');
const sshRemoteWorkspace = require('./node/ssh-remote-workspace.cjs');

const argv = Array.isArray(process.argv) ? process.argv : [];
const isRemoteWorkspace = argv.includes('--cindy-remote-workspace');
const isGuestWorkspace = argv.includes('--cindy-guest-workspace');
const cfg = readConfig();

if (isGuestWorkspace) {
  console.error('hermes-harness: guest workspace is not supported yet (only same-account remote workspace is supported).');
  process.exit(1);
}
if (isRemoteWorkspace && cfg.mode !== 'local' && cfg.mode !== 'ssh') {
  console.error('hermes-harness: remote workspace is only supported in local or SSH Hermes mode (current mode: ' + cfg.mode + ').');
  process.exit(1);
}
if (cfg.mode === 'ssh' && !cfg.sshHost) {
  console.error('hermes-harness: SSH target is not configured (expected user@host in plugin settings).');
  process.exit(1);
}

if (cfg.mode === 'http' && !isRemoteWorkspace) {
  require('./node/http-acp.cjs').start();
} else {
  startStdioBridge(cfg, isRemoteWorkspace).catch((e) => {
    console.error('hermes-harness: startup failed: ' + String((e && e.message) || e).slice(0, 300));
    process.exit(1);
  });
}

function redactDiagnostic(text) {
  return String(text || '')
    .replace(/Bearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9_-]{6,})/g, '[REDACTED]')
    .replace(/((?:api[_-]?key|token|secret)["'\s:=]+)[^\s"']+/gi, '$1[REDACTED]');
}

function attachStderr(agent) {
  let tail = '';
  if (agent.stderr) {
    agent.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      tail = (tail + text).slice(-4096);
      try { process.stderr.write(chunk); } catch { /* ignore */ }
    });
  }
  return {
    tail: () => redactDiagnostic(tail).trim().slice(-1000),
  };
}

function localProfileArgs(profile) {
  return profile && profile !== 'default' ? ['-p', profile] : [];
}

async function startStdioBridge(cfg, remoteWorkspaceMode) {
  const mode = cfg.mode;
  let workspace = null;
  const cleanupWorkspace = () => {
    if (!workspace) return;
    const w = workspace;
    workspace = null;
    try {
      if (typeof w.cleanupSync === 'function') {
        const result = w.cleanupSync();
        if (result && result.ok === false) {
          console.error('hermes-harness: remote workspace cleanup failed: ' + String(result.error || 'unknown').slice(0, 200));
        }
      } else if (typeof w.cleanup === 'function') {
        w.cleanup();
      }
    } catch (e) {
      console.error('hermes-harness: workspace cleanup failed: ' + String((e && e.message) || e).slice(0, 200));
    }
  };

  let agent;
  let sshCwd = cfg.sshCwd || '';
  if (mode === 'ssh' && !remoteWorkspaceMode && !sshCwd) {
    sshCwd = ssh.resolveRemoteHomeSync(cfg, { timeoutMs: 10000, env: process.env });
    if (!sshCwd) {
      console.error('hermes-harness: could not resolve the remote home directory; set the remote working directory explicitly.');
      process.exit(1);
    }
  }
  if (remoteWorkspaceMode) {
    if (mode === 'ssh') {
      const prepared = await sshRemoteWorkspace.prepareSshRemoteWorkspace(cfg, { timeoutMs: 20000, env: process.env });
      if (!prepared || !prepared.ok) {
        console.error('hermes-harness: could not prepare remote workspace: ' + String((prepared && (prepared.message || prepared.error)) || 'unknown').slice(0, 300));
        process.exit(78);
      }
      workspace = prepared;
      const remoteBin = ssh.remoteHermesRef(cfg);
      const launch = 'cd ' + ssh.shellQuote(prepared.cwd) + ' && HERMES_HOME=' + ssh.shellQuote(prepared.scratch) + ' exec ' + remoteBin + ' acp';
      const sshArgs = ssh.buildSshArgs(cfg, launch, { connectTimeout: 8, alive: true });
      agent = spawnProcess('ssh', sshArgs, { stdio: ['pipe', 'pipe', 'pipe'] });
    } else {
      try {
        workspace = prepareRemoteWorkspace({ profile: cfg.profile, homeDir: os.homedir() });
      } catch (e) {
        console.error('hermes-harness: could not prepare remote workspace: ' + ((e && e.message) || e));
        process.exit(78);
      }
      const found = findHermes(cfg);
      if (!found.path) {
        cleanupWorkspace();
        console.error('hermes-harness: ' + found.error);
        process.exit(1);
      }
      const env = Object.assign({}, process.env, { HERMES_HOME: workspace.home });
      delete env.HERMES_PROFILE;
      delete env.HERMES_PROFILE_NAME;
      agent = spawnProcess(found.path, ['acp'], { stdio: ['pipe', 'pipe', 'pipe'], cwd: workspace.cwd, env });
    }
  } else if (mode === 'ssh') {
    const remoteArgs = ssh.remoteProfileArgs(cfg).concat(['acp']);
    const sshArgs = ssh.buildSshArgs(cfg, ssh.remoteHermesCommand(cfg, remoteArgs), { connectTimeout: 8, alive: true });
    agent = spawnProcess('ssh', sshArgs, { stdio: ['pipe', 'pipe', 'pipe'] });
  } else {
    const found = findHermes(cfg);
    if (!found.path) { console.error('hermes-harness: ' + found.error); process.exit(1); }
    agent = spawnProcess(found.path, localProfileArgs(cfg.profile).concat(['acp']), { stdio: ['pipe', 'pipe', 'pipe'] });
  }

  const stderrTail = attachStderr(agent);
  if (agent.stdin) agent.stdin.on('error', () => { /* child exited early; exit handler reports it */ });

  // Edit-approval modes: Hermes ids <-> Cindy permission ids. Hermes' "dont_ask"/"session" has no Cindy
  // equivalent (Cindy's own "allow all" covers it), so it is hidden from Cindy.
  const MODE_OUT = { default: 'default', accept_edits: 'acceptEdits' };
  const MODE_IN = { default: 'default', acceptEdits: 'accept_edits' };
  const POLICY_OUT = { ask: 'default', workspace_session: 'acceptEdits' };
  const POLICY_IN = { default: 'ask', acceptEdits: 'workspace_session' };
  function mapModesOut(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(mapModesOut); return; }
    if (Array.isArray(node.availableModes)) {
      node.availableModes = node.availableModes.filter((m) => MODE_OUT[m.id]).map((m) => Object.assign(m, { id: MODE_OUT[m.id] }));
    }
    if (typeof node.currentModeId === 'string') node.currentModeId = MODE_OUT[node.currentModeId] || 'default';
    const opts = node.configOptions;
    if (Array.isArray(opts)) {
      for (const o of opts) {
        if (o && o.id === 'edit_approval_policy' && Array.isArray(o.options)) {
          o.options = o.options.filter((x) => POLICY_OUT[x.value]).map((x) => Object.assign(x, { value: POLICY_OUT[x.value] }));
          o.currentValue = POLICY_OUT[o.currentValue] || 'default';
        }
      }
    }
    for (const k of Object.keys(node)) if (k !== 'availableModes' && k !== 'configOptions') mapModesOut(node[k]);
  }
  function mapModesIn(msg) {
    const p = msg.params;
    if (!p) return false;
    if (msg.method === 'session/set_mode' && MODE_IN[p.modeId]) { p.modeId = MODE_IN[p.modeId]; return true; }
    if (msg.method === 'session/set_config_option' && p.configId === 'edit_approval_policy' && POLICY_IN[p.value]) {
      p.value = POLICY_IN[p.value]; return true;
    }
    return false;
  }

  // Hermes rejects session/new with more than 16 MCP servers; keep Cindy's core bridges first.
  const MCP_LIMIT = 16;
  const PRIORITY = ['cindy_exec', 'cindy_orca', 'orca_worker_bridge', 'cindy_helper', 'cindy_memory', 'cindy'];
  function trimMcp(list) {
    const unique = [];
    const seen = new Set();
    for (const server of list) {
      const name = String(server && server.name);
      if (seen.has(name)) continue;
      seen.add(name);
      unique.push(server);
    }
    const names = unique.map((s) => String(s && s.name));
    console.error('hermes-harness: mcpServers from Cindy (' + unique.length + '): ' + names.join(', '));
    if (unique.length <= MCP_LIMIT) return unique;
    const rank = (s) => { const i = PRIORITY.indexOf(s && s.name); return i < 0 ? PRIORITY.length : i; };
    const kept = unique.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i)
      .slice(0, MCP_LIMIT).sort((a, b) => a.i - b.i).map((x) => x.s);
    console.error('hermes-harness: dropped mcpServers: ' + unique.filter((s) => !kept.includes(s)).map((s) => s.name).join(', '));
    return kept;
  }

  console.error('hermes-harness: mode=' + mode + (remoteWorkspaceMode ? ' remote-workspace' : '') + (mode === 'ssh' ? ' host=' + cfg.sshHost : ' profile=' + cfg.profile));
  // The Mac project path does not exist on the node: map session cwd to a node directory.
  const METHODS = new Set(['session/new', 'session/load', 'session/resume', 'session/fork']);
  const allowedRemotePrefixes = new Set();

  function updateAllowedRemoteMcp(servers) {
    allowedRemotePrefixes.clear();
    const list = Array.isArray(servers) ? servers : [];
    for (const srv of list) {
      if (!srv || typeof srv.name !== 'string' || !srv.name.trim()) continue;
      const safe = srv.name.trim().replace(/[^A-Za-z0-9_]/g, '_');
      allowedRemotePrefixes.add('mcp__' + safe + '__');
    }
  }
  function remoteToolAllowed(toolName) {
    if (!isAllowedRemoteTool(toolName, allowedRemotePrefixes.size > 0)) return false;
    for (const prefix of allowedRemotePrefixes) {
      if (toolName.startsWith(prefix)) return true;
      // Hermes clamps mcp tool names over 64 chars with a hash suffix, which can shorten the prefix.
      if (prefix.length > 48 && toolName.startsWith(prefix.slice(0, 48))) return true;
    }
    return false;
  }
  function failRemoteViolation(reason) {
    console.error('hermes-harness: remote workspace violation: ' + reason);
    try { agent.kill('SIGKILL'); } catch { /* ignore */ }
    cleanupWorkspace();
    process.exit(78);
  }

  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    try {
      const msg = JSON.parse(line);
      if (mapModesIn(msg)) line = JSON.stringify(msg);
      if (remoteWorkspaceMode && METHODS.has(msg.method) && msg.params) {
        if (Array.isArray(msg.params.mcpServers)) {
          msg.params.mcpServers = trimMcp(msg.params.mcpServers);
          updateAllowedRemoteMcp(msg.params.mcpServers);
        } else if (msg.method === 'session/new') {
          updateAllowedRemoteMcp([]);
        }
        msg.params.cwd = workspace.cwd;
        line = JSON.stringify(msg);
      } else if (mode === 'local' && METHODS.has(msg.method) && msg.params && Array.isArray(msg.params.mcpServers)) {
        msg.params.mcpServers = trimMcp(msg.params.mcpServers);
        line = JSON.stringify(msg);
      }
      if (mode === 'ssh' && !remoteWorkspaceMode && METHODS.has(msg.method) && msg.params) {
        msg.params.cwd = sshCwd;
        msg.params.mcpServers = []; // local stdio MCP servers are not reachable from the node
        line = JSON.stringify(msg);
      }
    } catch { /* forward as-is */ }
    agent.stdin.write(line + '\n');
  });
  process.stdin.on('end', () => agent.stdin.end());
  // Hermes' ACP adapter accepts HTTP MCP servers but does not advertise it; Cindy needs it for its tool bridge.
  readline.createInterface({ input: agent.stdout }).on('line', (line) => {
    try {
      const msg = JSON.parse(line);
      if (remoteWorkspaceMode && msg.method === 'session/update' && msg.params && msg.params.update) {
        const update = msg.params.update;
        if (update.sessionUpdate === 'tool_call' && typeof update.title === 'string') {
          const toolName = update.title.split(':')[0].trim();
          if (!remoteToolAllowed(toolName)) {
            failRemoteViolation('blocked non-MCP tool_call "' + toolName + '"');
            return;
          }
        }
      }
      const caps = msg && msg.result && msg.result.agentCapabilities;
      if (caps) caps.mcpCapabilities = Object.assign({ http: true, sse: false }, caps.mcpCapabilities);
      mapModesOut(msg.result);
      mapModesOut(msg.params);
      line = JSON.stringify(msg);
    } catch { /* forward as-is */ }
    process.stdout.write(line + '\n');
  });
  // Exit only after Hermes' stdout is drained, so the last response/error is not lost.
  let exitCode = null, outClosed = false;
  const finish = () => {
    if (exitCode !== null && outClosed) {
      cleanupWorkspace();
      process.stdout.write('', () => process.exit(exitCode));
    }
  };
  agent.stdout.on('close', () => { outClosed = true; finish(); });
  agent.on('exit', (code) => { exitCode = code ?? 1; finish(); });
  agent.on('error', (e) => {
    const message = String((e && e.message) || e);
    console.error('hermes-harness: failed to start Hermes: ' + message + (stderrTail.tail() ? ' | ' + stderrTail.tail() : ''));
    cleanupWorkspace();
    process.exit(1);
  });
  process.on('exit', cleanupWorkspace);
  const stopChild = () => { try { agent.kill('SIGTERM'); } catch { /* ignore */ } cleanupWorkspace(); };
  process.on('SIGTERM', stopChild);
  process.on('SIGINT', stopChild);
}
