'use strict';

/**
 * Remote temporary profile preparation and cleanup for SSH remote workspaces.
 *
 * The remote side receives a small POSIX shell script over SSH. It copies the
 * source profile config into a throwaway profile, strips personal plugins/MCP/
 * hooks and forces `platform_toolsets.acp: []`, then links credential/cache
 * files from the source profile without reading their contents locally.
 */

const crypto = require('node:crypto');
const { execFile, execFileSync } = require('node:child_process');
const ssh = require('./ssh.cjs');

const PROFILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SCRATCH_NAME_RE = /^cindy-remote-[a-f0-9]{12,32}$/;

function validateScratchPath(scratch) {
  const s = String(scratch || '');
  if (!s.startsWith('/') || /[\r\n\0]/.test(s)) return '';
  if (s.split('/').some((segment) => segment === '..')) return '';
  if (!/\/profiles\/cindy-remote-[a-f0-9]{12,32}$/.test(s)) return '';
  if (!SCRATCH_NAME_RE.test(s.slice(s.lastIndexOf('/') + 1))) return '';
  return s;
}

function buildRemotePrepareScript(cfg, scratchName) {
  const name = String(scratchName || ('cindy-remote-' + crypto.randomBytes(6).toString('hex')));
  if (!SCRATCH_NAME_RE.test(name)) throw new Error('invalid remote scratch name');
  const profile = String((cfg && cfg.sshProfile) || 'default').trim() || 'default';
  if (profile !== 'default' && !PROFILE_RE.test(profile)) throw new Error('invalid SSH profile name');

  const awkProgram = [
    'BEGIN { skip=0; replaced=0; in_gateway=0; gateway_seen=0 }',
    '{',
    '  line=$0',
    '  sub(/\\r$/, "", line)',
    '  if (skip) {',
    '    if (line ~ /^[[:space:]]/ || line ~ /^[[:space:]]*$/ || line ~ /^[[:space:]]*#/) next',
    '    skip=0',
    '  }',
    '  if (in_gateway) {',
    '    if (line ~ /^[^[:space:]]/ && line !~ /^[[:space:]]*$/) { in_gateway=0 }',
    '    else {',
    '      if (line ~ /^[[:space:]]+standalone[[:space:]]*:/) next',
    '      print line',
    '      next',
    '    }',
    '  }',
    '  if (line ~ /^[A-Za-z_][A-Za-z0-9_]*[[:space:]]*:/) {',
    '    key=line',
    '    sub(/[[:space:]]*:.*/, "", key)',
    '    if (key == "gateway") { print "gateway:"; print "  standalone: true"; in_gateway=1; gateway_seen=1; next }',
    '    if (key == "platform_toolsets") { print "platform_toolsets:"; print "  acp: []"; replaced=1; skip=1; next }',
    '    if (key == "platforms" || key == "plugins" || key == "_default_plugins_installed" || key == "mcp_servers" || key == "hooks") { skip=1; next }',
    '  }',
    '  print line',
    '}',
    'END {',
    '  if (!replaced) { print "platform_toolsets:"; print "  acp: []" }',
    '  if (!gateway_seen) { print "gateway:"; print "  standalone: true" }',
    '}',
  ].join('\n');

  const lines = [
    'set -eu',
    'umask 077',
    'PROFILE=' + ssh.shellQuote(profile),
    'REMOTE_HOME="${HERMES_HOME:-$HOME/.hermes}"',
    'if [ "$PROFILE" = "default" ]; then SOURCE="$REMOTE_HOME"; else SOURCE="$REMOTE_HOME/profiles/$PROFILE"; fi',
    'if [ ! -f "$SOURCE/config.yaml" ]; then printf "ERROR=config-not-found\\n" >&2; exit 78; fi',
    'mkdir -p "$REMOTE_HOME/profiles"',
    'find "$REMOTE_HOME/profiles" -mindepth 1 -maxdepth 1 -type d -name "cindy-remote-*" -mmin +60 -exec rm -rf -- {} + 2>/dev/null || true',
    'SCRATCH="$REMOTE_HOME/profiles/"' + ssh.shellQuote(name),
    'if [ -e "$SCRATCH" ]; then printf "ERROR=scratch-exists\\n" >&2; exit 78; fi',
    'fail() { rc=$?; trap - EXIT; if [ -n "$SCRATCH" ] && [ -d "$SCRATCH" ]; then rm -rf -- "$SCRATCH"; fi; exit "$rc"; }',
    'trap fail EXIT',
    'mkdir "$SCRATCH"',
    'chmod 700 "$SCRATCH"',
    'awk ' + ssh.shellQuote(awkProgram) + ' "$SOURCE/config.yaml" > "$SCRATCH/config.yaml.tmp"',
    'chmod 600 "$SCRATCH/config.yaml.tmp"',
    'mv "$SCRATCH/config.yaml.tmp" "$SCRATCH/config.yaml"',
    'mkdir "$SCRATCH/cwd"',
    'chmod 700 "$SCRATCH/cwd"',
    'for name in .env auth.json credentials models_dev_cache.json models_dev_cache.etag provider_models_cache.json; do',
    '  if [ -e "$SOURCE/$name" ]; then ln -s "$SOURCE/$name" "$SCRATCH/$name" 2>/dev/null || true; fi',
    'done',
    'trap - EXIT',
    'printf "HOME=%s\\n" "$HOME"',
    'printf "PROFILE=%s\\n" "$PROFILE"',
    'printf "SCRATCH=%s\\n" "$SCRATCH"',
    'printf "CWD=%s\\n" "$SCRATCH/cwd"',
  ];
  return lines.join('\n') + '\n';
}

function parsePrepareOutput(stdout) {
  const values = {};
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line);
    if (!match) continue;
    values[match[1]] = match[2];
  }
  const home = String(values.HOME || '').trim();
  const profile = String(values.PROFILE || '').trim();
  const scratch = validateScratchPath(values.SCRATCH);
  const cwd = String(values.CWD || '').trim();
  if (!/^\/[^\r\n\0]*$/.test(home)) return { ok: false, error: 'invalid-remote-home' };
  if (profile !== 'default' && !PROFILE_RE.test(profile)) return { ok: false, error: 'invalid-remote-profile' };
  if (!scratch) return { ok: false, error: 'invalid-remote-scratch' };
  if (cwd !== scratch + '/cwd') return { ok: false, error: 'invalid-remote-cwd' };
  return { ok: true, home, profile, scratch, cwd };
}

function buildCleanupScript(scratch) {
  const valid = validateScratchPath(scratch);
  if (!valid) return '';
  return 'rm -rf -- ' + ssh.shellQuote(valid);
}

function sshOptions(cfg, options, overrides) {
  const opts = options || {};
  const timeoutMs = (overrides && overrides.timeoutMs) || opts.timeoutMs || 15000;
  const args = ssh.buildSshArgs(cfg, overrides.script, {
    connectTimeout: overrides.connectTimeout || opts.connectTimeout || 8,
    alive: false,
    home: opts.home,
    env: opts.env,
  });
  return { args, timeoutMs, env: opts.env || process.env };
}

function prepareSshRemoteWorkspace(cfg, options) {
  return new Promise((resolve) => {
    if (!cfg || !cfg.sshHost) { resolve({ ok: false, error: 'invalid-sshHost' }); return; }
    const profile = String(cfg.sshProfile || 'default').trim() || 'default';
    if (profile !== 'default' && !PROFILE_RE.test(profile)) { resolve({ ok: false, error: 'invalid-sshProfile' }); return; }
    const scratchName = 'cindy-remote-' + crypto.randomBytes(6).toString('hex');
    let script;
    let run;
    try {
      script = buildRemotePrepareScript(cfg, scratchName);
      run = sshOptions(cfg, options, { script, connectTimeout: 8, timeoutMs: 20000 });
    } catch (e) {
      resolve({ ok: false, error: 'remote-prepare-failed', message: String((e && e.message) || e).slice(0, 200) });
      return;
    }
    try {
      execFile('ssh', run.args, { timeout: run.timeoutMs, maxBuffer: 64 * 1024, encoding: 'utf8', env: run.env }, (err, stdout, stderr) => {
        if (err) {
          const message = String((stderr || '').trim() || (err && err.message) || err).slice(0, 300);
          resolve({ ok: false, error: 'remote-prepare-failed', message });
          return;
        }
        const parsed = parsePrepareOutput(stdout);
        if (!parsed.ok) {
          resolve({ ok: false, error: parsed.error });
          return;
        }
        resolve({
          ok: true,
          home: parsed.home,
          profile: parsed.profile,
          scratch: parsed.scratch,
          cwd: parsed.cwd,
          cleanup: () => cleanupRemoteWorkspace(cfg, parsed.scratch, options),
          cleanupSync: () => cleanupRemoteWorkspaceSync(cfg, parsed.scratch, options),
        });
      });
    } catch (e) {
      resolve({ ok: false, error: 'remote-prepare-failed', message: String((e && e.message) || e).slice(0, 200) });
    }
  });
}

function cleanupRemoteWorkspace(cfg, scratch, options) {
  return new Promise((resolve) => {
    const valid = validateScratchPath(scratch);
    if (!valid) { resolve({ ok: false, error: 'invalid-scratch-path' }); return; }
    if (!cfg || !cfg.sshHost) { resolve({ ok: false, error: 'invalid-sshHost' }); return; }
    let run;
    try {
      run = sshOptions(cfg, options, { script: buildCleanupScript(valid), connectTimeout: 6, timeoutMs: 5000 });
    } catch (e) {
      resolve({ ok: false, error: 'remote-cleanup-failed', message: String((e && e.message) || e).slice(0, 200) });
      return;
    }
    try {
      execFile('ssh', run.args, { timeout: run.timeoutMs, maxBuffer: 16 * 1024, encoding: 'utf8', env: run.env }, (err, stdout, stderr) => {
        if (err) {
          const message = String((stderr || '').trim() || (err && err.message) || err).slice(0, 200);
          resolve({ ok: false, error: 'remote-cleanup-failed', message });
        } else {
          resolve({ ok: true });
        }
      });
    } catch (e) {
      resolve({ ok: false, error: 'remote-cleanup-failed', message: String((e && e.message) || e).slice(0, 200) });
    }
  });
}

function cleanupRemoteWorkspaceSync(cfg, scratch, options) {
  const valid = validateScratchPath(scratch);
  if (!valid) return { ok: false, error: 'invalid-scratch-path' };
  if (!cfg || !cfg.sshHost) return { ok: false, error: 'invalid-sshHost' };
  try {
    const run = sshOptions(cfg, options, { script: buildCleanupScript(valid), connectTimeout: 6, timeoutMs: 5000 });
    execFileSync('ssh', run.args, { timeout: run.timeoutMs, maxBuffer: 16 * 1024, stdio: 'ignore', env: run.env });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: 'remote-cleanup-failed', message: String((e && e.message) || e).slice(0, 200) };
  }
}

module.exports = {
  SCRATCH_NAME_RE,
  validateScratchPath,
  buildRemotePrepareScript,
  parsePrepareOutput,
  buildCleanupScript,
  prepareSshRemoteWorkspace,
  cleanupRemoteWorkspace,
  cleanupRemoteWorkspaceSync,
};
