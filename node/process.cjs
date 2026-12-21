'use strict';

/**
 * Cross-platform child process helpers.
 * On Windows, .cmd/.bat shims (common for npm-installed CLIs) cannot be spawned
 * directly without a shell. We route them through cmd.exe with quoted arguments
 * while keeping non-Windows and .exe commands direct and shell-free.
 */

const { spawn } = require('node:child_process');

function isWindows(options) {
  const platform = options && options.platform ? options.platform : process.platform;
  return platform === 'win32';
}

function quoteWindowsArg(value) {
  const s = String(value == null ? '' : value);
  if (!s) return '""';
  return '"' + s.replace(/"/g, '\\"') + '"';
}

function commandSpec(command, args, options) {
  const opts = Object.assign({}, options || {});
  const platform = opts.platform;
  delete opts.platform;
  const list = Array.isArray(args) ? args.slice() : [];
  const cmd = String(command == null ? '' : command);
  if (!isWindows({ platform }) || !/\.(?:cmd|bat)$/i.test(cmd)) {
    return { command: cmd, args: list, options: opts };
  }
  const env = opts.env || process.env;
  const comspec = env.ComSpec || env.COMSPEC || 'cmd.exe';
  const line = '"' + [cmd].concat(list).map(quoteWindowsArg).join(' ') + '"';
  return {
    command: comspec,
    args: ['/d', '/s', '/c', line],
    options: Object.assign({}, opts, { windowsVerbatimArguments: true }),
  };
}

function spawnProcess(command, args, options) {
  const spec = commandSpec(command, args, options);
  return spawn(spec.command, spec.args, spec.options);
}

function runProcess(command, args, timeoutMs, options) {
  return new Promise((resolve) => {
    let child;
    let settled = false;
    let stdout = '';
    let stderr = '';
    let timer = null;
    const MAX = 128 * 1024;
    const append = (current, chunk) => {
      if (current.length >= MAX) return current;
      return (current + String(chunk || '')).slice(0, MAX);
    };
    const finish = (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ err: err || null, stdout, stderr });
    };
    try {
      child = spawnProcess(command, args, options || {});
    } catch (e) {
      finish(e);
      return;
    }
    if (child.stdout) child.stdout.on('data', (chunk) => { stdout = append(stdout, chunk); });
    if (child.stderr) child.stderr.on('data', (chunk) => { stderr = append(stderr, chunk); });
    child.on('error', (e) => finish(e));
    child.on('close', (code, signal) => {
      if (code === 0) { finish(null); return; }
      const err = new Error('process exited with code ' + (code == null ? 'null' : code));
      err.code = code;
      err.signal = signal;
      finish(err);
    });
    const ms = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : 15000;
    timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      const err = new Error('process timed out after ' + ms + 'ms');
      err.killed = true;
      finish(err);
    }, ms);
    if (timer && typeof timer.unref === 'function') timer.unref();
  });
}

module.exports = { isWindows, quoteWindowsArg, commandSpec, spawnProcess, runProcess };
