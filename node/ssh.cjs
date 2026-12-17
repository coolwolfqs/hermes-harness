'use strict';

/**
 * SSH argument construction for the Hermes harness.
 *
 * All arguments are passed directly to `spawn('ssh', argv)` (never through a
 * local shell). Extra options are validated against a small whitelist so the
 * settings file cannot inject arbitrary ssh options or shell syntax.
 */

const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');
const paths = require('./paths.cjs');

const STANDALONE_FLAGS = new Set(['-4', '-6', '-C', '-q', '-v', '-vv', '-vvv']);
const ALLOWED_OPTIONS = new Set([
  'ConnectTimeout', 'ServerAliveInterval', 'ServerAliveCountMax', 'TCPKeepAlive',
  'Compression', 'AddressFamily', 'PubkeyAuthentication', 'PasswordAuthentication',
  'PreferredAuthentications', 'StrictHostKeyChecking', 'UserKnownHostsFile',
  'IdentitiesOnly', 'ForwardAgent', 'HostKeyAlgorithms', 'KexAlgorithms', 'Ciphers',
  'MACs', 'IPQoS',
]);

function splitArgs(input) {
  const s = String(input == null ? '' : input).trim();
  if (!s) return [];
  const out = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (quote === '"' && ch === '\\' && i + 1 < s.length) {
        current += s[++i];
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) { out.push(current); current = ''; }
      continue;
    }
    if (ch === '\\' && i + 1 < s.length) {
      current += s[++i];
      continue;
    }
    current += ch;
  }
  if (quote) return null;
  if (current) out.push(current);
  return out;
}

function parseOptionAssignment(raw) {
  const match = /^([A-Za-z][A-Za-z0-9]*)=(.*)$/.exec(String(raw || ''));
  if (!match) return null;
  if (!ALLOWED_OPTIONS.has(match[1])) return null;
  if (!match[2] || match[2].length > 512 || /[\r\n\0]/.test(match[2])) return null;
  return { key: match[1], value: match[2] };
}

/** Parse and validate `sshExtraArgs`; returns { ok, tokens } or { ok: false }. */
function parseSshExtraArgs(input) {
  const raw = String(input == null ? '' : input).trim();
  if (!raw) return { ok: true, tokens: [] };
  if (raw.length > 1024) return { ok: false, tokens: [] };
  const tokens = splitArgs(raw);
  if (!tokens) return { ok: false, tokens: [] };
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (STANDALONE_FLAGS.has(token)) {
      out.push(token);
      continue;
    }
    let assignment = null;
    if (token === '-o') {
      if (i + 1 >= tokens.length) return { ok: false, tokens: [] };
      assignment = tokens[++i];
    } else if (token.startsWith('-o') && token.length > 2) {
      assignment = token.slice(2);
    } else {
      return { ok: false, tokens: [] };
    }
    const parsed = parseOptionAssignment(assignment);
    if (!parsed) return { ok: false, tokens: [] };
    out.push('-o', parsed.key + '=' + parsed.value);
  }
  return { ok: true, tokens: out };
}

function shellQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

function remoteHermesBin(cfg) {
  const configured = String((cfg && cfg.sshHermesPath) || '').trim();
  return configured || 'hermes';
}

function shellQuoteHomePath(value) {
  const s = String(value == null ? '' : value);
  if (s === '~') return '"$HOME"';
  if (s.startsWith('~/') || s.startsWith('~\\')) {
    const rest = s.slice(2).replace(/\\/g, '/');
    return '"$HOME"/' + shellQuote(rest);
  }
  return shellQuote(s);
}

function remoteHermesRef(cfg) {
  const bin = remoteHermesBin(cfg);
  return bin === 'hermes' ? 'hermes' : shellQuoteHomePath(bin);
}

function remoteProfileArgs(cfg) {
  const profile = String((cfg && cfg.sshProfile) || '').trim();
  return profile && profile !== 'default' ? ['-p', profile] : [];
}

function remoteHermesCommand(cfg, args) {
  const rendered = remoteHermesRef(cfg);
  const rest = (args || []).map((arg) => (/^[A-Za-z0-9._\/-]+$/.test(String(arg)) ? String(arg) : shellQuote(arg)));
  return [rendered].concat(rest).join(' ');
}

function remoteStatusCommand(cfg) {
  const rendered = remoteHermesRef(cfg);
  const profile = remoteProfileArgs(cfg).map((arg) => (/^[A-Za-z0-9._\/-]+$/.test(arg) ? arg : shellQuote(arg))).join(' ');
  const acpPrefix = profile ? rendered + ' ' + profile : rendered;
  return rendered + ' --version | head -1; ' + acpPrefix + ' acp --check 2>&1 | tail -1';
}

function expandIdentityFile(file, options) {
  const raw = String(file || '').trim();
  if (!raw) return '';
  if (raw === '~') return paths.homeDir(options);
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    return path.join(paths.homeDir(options), raw.slice(2));
  }
  return raw;
}

/**
 * Build the full ssh argv up to and including the remote command.
 * options: { home, env, connectTimeout, alive }
 */
function buildSshArgs(cfg, remoteCommand, options) {
  const opts = options || {};
  const args = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=' + (opts.connectTimeout || 8)];
  if (opts.alive !== false) {
    args.push('-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4');
  }
  const port = String((cfg && cfg.sshPort) || '').trim();
  if (port) args.push('-p', port);
  const identity = expandIdentityFile(cfg && cfg.sshIdentityFile, opts);
  if (identity) args.push('-i', identity);
  const jump = String((cfg && cfg.sshProxyJump) || '').trim();
  if (jump) args.push('-J', jump);
  const extra = parseSshExtraArgs(cfg && cfg.sshExtraArgs);
  if (extra.ok && extra.tokens.length) args.push(...extra.tokens);
  const host = String((cfg && cfg.sshHost) || '');
  if (!host || host.startsWith('-') || /[\r\n\0\s]/.test(host)) throw new Error('invalid ssh host');
  args.push(host, String(remoteCommand || ''));
  return args;
}

function parseRemoteHome(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const value = lines.length ? lines[lines.length - 1] : '';
  return /^\/[^\r\n\0]*$/.test(value) ? value : '';
}

function remoteHomeArgs(cfg, options) {
  return buildSshArgs(cfg, 'printf %s "$HOME"', Object.assign({ connectTimeout: 6, alive: false }, options || {}));
}

function resolveRemoteHome(cfg, options) {
  const opts = options || {};
  return new Promise((resolve) => {
    try {
      execFile('ssh', remoteHomeArgs(cfg, opts), {
        timeout: opts.timeoutMs || 10000,
        maxBuffer: 16 * 1024,
        encoding: 'utf8',
      }, (err, stdout) => {
        if (err) { resolve(''); return; }
        resolve(parseRemoteHome(stdout));
      });
    } catch {
      resolve('');
    }
  });
}

function resolveRemoteHomeSync(cfg, options) {
  const opts = options || {};
  try {
    const stdout = execFileSync('ssh', remoteHomeArgs(cfg, opts), {
      timeout: opts.timeoutMs || 10000,
      maxBuffer: 16 * 1024,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return parseRemoteHome(stdout);
  } catch {
    return '';
  }
}

module.exports = {
  splitArgs,
  parseSshExtraArgs,
  shellQuote,
  shellQuoteHomePath,
  remoteHermesRef,
  remoteProfileArgs,
  remoteHermesCommand,
  remoteStatusCommand,
  buildSshArgs,
  expandIdentityFile,
  parseRemoteHome,
  resolveRemoteHome,
  resolveRemoteHomeSync,
};
