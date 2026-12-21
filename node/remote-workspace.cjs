'use strict';

/**
 * Isolated workspace for Cindy remote-workspace tasks.
 *
 * Hermes normally reads the user's profile (config, plugins, skills, memory) and
 * exposes its built-in file/terminal tools. For a Cindy remote workspace the
 * project lives on another computer, so we launch Hermes against a throwaway
 * profile whose ACP platform has zero built-in toolsets; only the HTTP MCP
 * servers Cindy passes in session/new are added to the tool surface.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const paths = require('./paths.cjs');

function sourceProfileDir(profile, homeDir, env) {
  return paths.profileDir(profile || 'cindy', { home: homeDir, env: env || process.env });
}

function patchConfigForRemoteWorkspace(text) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  let replaced = false;
  const removeKeys = new Set([
    'platform_toolsets', 'platforms', 'plugins', '_default_plugins_installed', 'mcp_servers', 'hooks',
  ]);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*:/.exec(line);
    if (m && removeKeys.has(m[1])) {
      const key = m[1];
      if (key === 'platform_toolsets') {
        replaced = true;
        out.push('platform_toolsets:');
        out.push('  acp: []');
      }
      // Skip the block's indented children / blank lines / comment-only lines.
      let j = i + 1;
      while (j < lines.length) {
        const l = lines[j];
        if (l.trim() === '' || /^\s/.test(l) || l.trim().startsWith('#')) { j++; continue; }
        break;
      }
      i = j - 1;
      continue;
    }
    out.push(line);
  }
  if (!replaced) {
    if (out.length && out[out.length - 1].trim() !== '') out.push('');
    out.push('platform_toolsets:');
    out.push('  acp: []');
  }
  ensureStandaloneGateway(out);
  return out.join('\n') + (/\n$/.test(text) || !text ? '\n' : '');
}

function ensureStandaloneGateway(lines) {
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^gateway:\s*(?:#.*)?$/.test(lines[i]) || /^gateway:\s*\{/.test(lines[i])) { start = i; break; }
  }
  if (start < 0) {
    if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('');
    lines.push('gateway:');
    lines.push('  standalone: true');
    return;
  }
  if (/^gateway:\s*\{/.test(lines[start])) lines[start] = 'gateway:';
  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end];
    if (line.trim() === '' || /^\s/.test(line) || line.trim().startsWith('#')) { end += 1; continue; }
    break;
  }
  for (let i = start + 1; i < end; i++) {
    const m = /^(\s+)standalone\s*:/.exec(lines[i]);
    if (m) {
      lines[i] = m[1] + 'standalone: true';
      return;
    }
  }
  let indent = '  ';
  for (let i = start + 1; i < end; i++) {
    const m = /^(\s+)\S/.exec(lines[i]);
    if (m) { indent = m[1]; break; }
  }
  lines.splice(start + 1, 0, indent + 'standalone: true');
}

function cleanupStaleScratchProfiles(profilesRoot, options) {
  const maxAgeMs = options && typeof options.maxAgeMs === 'number' ? options.maxAgeMs : 60 * 60 * 1000;
  const now = options && typeof options.now === 'number' ? options.now : Date.now();
  let removed = 0;
  let entries = [];
  try { entries = fs.readdirSync(profilesRoot, { withFileTypes: true }); } catch { return 0; }
  for (const entry of entries) {
    if (!entry.isDirectory() || !paths.isScratchProfileName(entry.name)) continue;
    const full = path.join(profilesRoot, entry.name);
    try {
      const st = fs.statSync(full);
      if (now - st.mtimeMs < maxAgeMs) continue;
      fs.rmSync(full, { recursive: true, force: true });
      removed += 1;
    } catch { /* best effort */ }
  }
  return removed;
}

function prepareRemoteWorkspace(options) {
  const opts = options || {};
  const env = opts.env || process.env;
  const homeDir = opts.homeDir || paths.homeDir({ env });
  const pathOpts = { home: homeDir, env };
  const source = sourceProfileDir(opts.profile, homeDir, env);
  const sourceConfig = path.join(source, 'config.yaml');
  if (!fs.existsSync(sourceConfig)) {
    throw new Error('Hermes profile config not found: ' + sourceConfig);
  }
  const profilesRoot = opts.profilesRoot || paths.profilesRoot(pathOpts);
  fs.mkdirSync(profilesRoot, { recursive: true, mode: 0o700 });
  cleanupStaleScratchProfiles(profilesRoot, opts);
  // Hermes profile names are lowercase; an uppercase mkdtemp suffix would be
  // treated as the generic "custom" profile and miss the bootstrap record.
  const scratch = path.join(profilesRoot, 'cindy-remote-' + crypto.randomBytes(6).toString('hex'));
  let bootstrapCopy = '';
  try {
    fs.mkdirSync(scratch, { mode: 0o700 });
    fs.chmodSync(scratch, 0o700);
    const cwd = path.join(scratch, 'cwd');
    fs.mkdirSync(cwd, { mode: 0o700 });
    const original = fs.readFileSync(sourceConfig, 'utf8');
    fs.writeFileSync(path.join(scratch, 'config.yaml'), patchConfigForRemoteWorkspace(original), { mode: 0o600 });
    // Credentials are read by Hermes itself; the plugin never parses or logs them.
    for (const name of ['.env', 'auth.json', 'credentials', 'models_dev_cache.json', 'models_dev_cache.etag', 'provider_models_cache.json']) {
      const src = path.join(source, name);
      if (!fs.existsSync(src)) continue;
      const dest = path.join(scratch, name);
      try {
        fs.symlinkSync(src, dest, 'file');
      } catch {
        // Windows may reject file symlinks without Developer Mode/privileges.
        // Copy the profile-owned credential file into the temporary profile
        // (never parsed by the plugin) and clean it up with the scratch dir.
        try { fs.copyFileSync(src, dest); fs.chmodSync(dest, 0o600); } catch { /* best effort */ }
      }
    }
    // Reuse the source profile's completed home-maintenance record for this
    // throwaway profile so Hermes does not run/retry network maintenance on
    // every remote task start.
    try {
      const sourceName = opts.profile && opts.profile !== 'default' ? opts.profile : 'default';
      const installsRoot = paths.installsRoot(pathOpts);
      const installDirs = fs.readdirSync(installsRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory()).map((d) => d.name).sort();
      const sourceRecord = installDirs.map((d) => path.join(installsRoot, d, 'bootstrap', sourceName + '.json'))
        .find((f) => fs.existsSync(f));
      if (sourceRecord) {
        const dest = path.join(path.dirname(sourceRecord), path.basename(scratch) + '.json');
        fs.copyFileSync(sourceRecord, dest);
        bootstrapCopy = dest;
      }
    } catch { /* maintenance still runs; best effort only */ }
    return {
      home: scratch,
      cwd,
      cleanup() {
        try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* ignore */ }
        if (bootstrapCopy) {
          try { fs.unlinkSync(bootstrapCopy); } catch { /* ignore */ }
        }
      },
    };
  } catch (e) {
    try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* ignore */ }
    throw e;
  }
}

function isAllowedRemoteTool(toolName, hasSessionMcpServers) {
  if (!hasSessionMcpServers) return false;
  return typeof toolName === 'string' && /^mcp__[A-Za-z0-9_]+__/.test(toolName);
}

module.exports = {
  sourceProfileDir,
  patchConfigForRemoteWorkspace,
  cleanupStaleScratchProfiles,
  prepareRemoteWorkspace,
  isAllowedRemoteTool,
};
