'use strict';

/**
 * Cross-platform path resolution for the Hermes harness.
 *
 * Every path used by the plugin (settings, runtime bridge, Hermes profiles,
 * Hermes executable candidates and Cindy's local database) is resolved here so
 * platform differences and environment overrides live in one place.
 *
 * No credential files or contents are read by this module.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function envOf(options) {
  return (options && options.env) || process.env;
}

function platformOf(options) {
  return (options && options.platform) || process.platform;
}

function homeDir(options) {
  if (options && options.home) return options.home;
  const env = envOf(options);
  const platform = platformOf(options);
  if (platform === 'win32') return env.USERPROFILE || env.HOME || os.homedir();
  return env.HOME || os.homedir();
}

function dedupe(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

/** Plugin data directory (settings.json / runtime.json live here). */
function pluginDataDir(options) {
  const env = envOf(options);
  const platform = platformOf(options);
  const home = homeDir(options);
  if (typeof env.HERMES_HARNESS_DATA_DIR === 'string' && env.HERMES_HARNESS_DATA_DIR.trim()) {
    return env.HERMES_HARNESS_DATA_DIR.trim();
  }
  if (platform === 'win32') {
    const appData = env.APPDATA || env.LOCALAPPDATA || path.join(home, 'AppData', 'Roaming');
    return path.join(appData, 'cindy-hermes');
  }
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'cindy-hermes');
  }
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'cindy-hermes');
}

function legacySettingsPath(options) {
  return path.join(homeDir(options), '.local', 'share', 'cindy-hermes', 'settings.json');
}

/**
 * Settings file path.
 * Order: explicit option -> HERMES_HARNESS_SETTINGS -> platform data directory.
 * Existing installs that still have the old ~/.local/share file keep using it
 * when the new platform location does not exist yet.
 */
function settingsFilePath(options) {
  if (options && options.settingsFile) return options.settingsFile;
  const env = envOf(options);
  if (typeof env.HERMES_HARNESS_SETTINGS === 'string' && env.HERMES_HARNESS_SETTINGS.trim()) {
    return env.HERMES_HARNESS_SETTINGS.trim();
  }
  const primary = path.join(pluginDataDir(options), 'settings.json');
  const legacy = legacySettingsPath(options);
  if (primary !== legacy && !fs.existsSync(primary) && fs.existsSync(legacy)) return legacy;
  return primary;
}

function runtimeFilePath(options) {
  if (options && options.runtimeFile) return options.runtimeFile;
  const env = envOf(options);
  if (typeof env.HERMES_HARNESS_RUNTIME === 'string' && env.HERMES_HARNESS_RUNTIME.trim()) {
    return env.HERMES_HARNESS_RUNTIME.trim();
  }
  return path.join(path.dirname(settingsFilePath(options)), 'runtime.json');
}

/** Model discovery disk cache path (no credentials are stored in this file). */
function modelCacheFilePath(options) {
  if (options && options.modelCacheFile) return options.modelCacheFile;
  const env = envOf(options);
  if (typeof env.HERMES_HARNESS_MODEL_CACHE === 'string' && env.HERMES_HARNESS_MODEL_CACHE.trim()) {
    return env.HERMES_HARNESS_MODEL_CACHE.trim();
  }
  return path.join(path.dirname(settingsFilePath(options)), 'model-cache.json');
}

/** Redacted connection status cache path (never stores credentials). */
function statusCacheFilePath(options) {
  if (options && options.statusCacheFile) return options.statusCacheFile;
  const env = envOf(options);
  if (typeof env.HERMES_HARNESS_STATUS_CACHE === 'string' && env.HERMES_HARNESS_STATUS_CACHE.trim()) {
    return env.HERMES_HARNESS_STATUS_CACHE.trim();
  }
  return path.join(path.dirname(settingsFilePath(options)), 'status-cache.json');
}

/** Redacted connection-health history path (never stores credentials). */
function healthHistoryFilePath(options) {
  if (options && options.healthHistoryFile) return options.healthHistoryFile;
  const env = envOf(options);
  if (typeof env.HERMES_HARNESS_HEALTH_HISTORY === 'string' && env.HERMES_HARNESS_HEALTH_HISTORY.trim()) {
    return env.HERMES_HARNESS_HEALTH_HISTORY.trim();
  }
  return path.join(path.dirname(settingsFilePath(options)), 'health-history.json');
}

/** Hermes home root (respects HERMES_HOME; on Windows prefers %LOCALAPPDATA%\hermes when ~/.hermes is absent). */
function hermesHome(options) {
  if (options && options.hermesHome) return options.hermesHome;
  const env = envOf(options);
  if (typeof env.HERMES_HOME === 'string' && path.isAbsolute(env.HERMES_HOME.trim())) {
    return env.HERMES_HOME.trim();
  }
  const home = homeDir(options);
  const dotHome = path.join(home, '.hermes');
  if (platformOf(options) === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const winHome = path.join(localAppData, 'hermes');
    if (fs.existsSync(path.join(dotHome, 'config.yaml'))) return dotHome;
    if (fs.existsSync(path.join(winHome, 'config.yaml'))) return winHome;
    if (fs.existsSync(dotHome)) return dotHome;
    if (fs.existsSync(winHome)) return winHome;
  }
  return dotHome;
}

function profileDir(profile, options) {
  const root = hermesHome(options);
  if (!profile || profile === 'default') return root;
  return path.join(root, 'profiles', profile);
}

function profileConfigPath(profile, options) {
  return path.join(profileDir(profile, options), 'config.yaml');
}

function profilesRoot(options) {
  return path.join(hermesHome(options), 'profiles');
}

function installsRoot(options) {
  return path.join(hermesHome(options), 'installs');
}

/** Candidate hermes executables in lookup order. */
function hermesExecutableCandidates(options) {
  const env = envOf(options);
  const platform = platformOf(options);
  const home = homeDir(options);
  const names = platform === 'win32'
    ? ['hermes.exe', 'hermes.cmd', 'hermes.bat', 'hermes']
    : ['hermes'];
  const dirs = [];
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    dirs.push(path.join(localAppData, 'Programs', 'hermes'));
    dirs.push(path.join(appData, 'npm'));
    dirs.push(path.join(home, '.local', 'bin'));
  } else {
    dirs.push(path.join(home, '.local', 'bin'));
    if (platform === 'darwin') {
      dirs.push('/opt/homebrew/bin');
      dirs.push('/usr/local/bin');
    } else {
      dirs.push('/usr/local/bin');
      dirs.push('/usr/bin');
    }
  }
  for (const raw of String(env.PATH || '').split(path.delimiter)) {
    const dir = raw.trim().replace(/^"|"$/g, '');
    if (dir && path.isAbsolute(dir)) dirs.push(dir);
  }
  const candidates = [];
  for (const dir of dedupe(dirs)) {
    for (const name of names) candidates.push(path.join(dir, name));
  }
  return candidates;
}

/** Directories where Cindy stores its local owner database(s). */
function cindyDataDirs(options) {
  if (options && Array.isArray(options.cindyDataDirs)) return dedupe(options.cindyDataDirs);
  const env = envOf(options);
  const platform = platformOf(options);
  const home = homeDir(options);
  const dirs = [];
  if (typeof env.CINDY_DATA_DIR === 'string' && env.CINDY_DATA_DIR.trim()) {
    const delimiter = platform === 'win32' ? ';' : ':';
    for (const part of env.CINDY_DATA_DIR.split(delimiter)) {
      if (part.trim()) dirs.push(part.trim());
    }
    if (dirs.length) return dedupe(dirs);
  }
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    dirs.push(path.join(appData, 'Cindy'));
    if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, 'Cindy'));
  } else if (platform === 'darwin') {
    dirs.push(path.join(home, 'Library', 'Application Support', 'Cindy'));
  } else {
    dirs.push(path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Cindy'));
  }
  return dedupe(dirs);
}

/**
 * Non-empty Cindy SQLite candidate files, newest first.
 * Looks at the top-level app data directory (current Cindy layout) and
 * owners/<owner>/ subdirectories (compatibility with older layouts).
 */
function cindyDbCandidates(options) {
  const found = new Map();
  const add = (file) => {
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size <= 0 || found.has(file)) return;
      found.set(file, st.mtimeMs || 0);
    } catch { /* ignore */ }
  };
  for (const dir of cindyDataDirs(options)) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (entry.isFile() && /^cindy-.*\.db$/.test(entry.name)) add(path.join(dir, entry.name));
    }
    let owners;
    try { owners = fs.readdirSync(path.join(dir, 'owners'), { withFileTypes: true }); } catch { continue; }
    for (const owner of owners) {
      if (!owner.isDirectory()) continue;
      const ownerDir = path.join(dir, 'owners', owner.name);
      let files;
      try { files = fs.readdirSync(ownerDir); } catch { continue; }
      for (const name of files) {
        if (/^cindy-.*\.db$/.test(name)) add(path.join(ownerDir, name));
      }
    }
  }
  return Array.from(found.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([file]) => file);
}

const SCRATCH_PROFILE_RE = /^cindy-remote-[a-f0-9]{12,32}$/;

function isScratchProfileName(name) {
  return typeof name === 'string' && SCRATCH_PROFILE_RE.test(name.trim());
}

/** Enumerate local Hermes profiles: default (root config) plus profiles/<name>. */
function listHermesProfiles(options) {
  const out = [];
  const rootConfig = profileConfigPath('default', options);
  out.push({ id: 'default', exists: fs.existsSync(rootConfig) });
  let entries = [];
  try { entries = fs.readdirSync(profilesRoot(options), { withFileTypes: true }); } catch { /* no profiles dir */ }
  const names = entries.filter((entry) => entry.isDirectory() && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(entry.name) && !isScratchProfileName(entry.name))
    .map((entry) => entry.name).sort();
  for (const name of names) {
    if (fs.existsSync(profileConfigPath(name, options))) out.push({ id: name, exists: true });
  }
  return out;
}

/**
 * Auto-detect the initial Hermes profile when no explicit profile is configured.
 * Prefer "cindy" when its config exists; otherwise fall back to "default".
 */
function detectDefaultProfile(options) {
  if (fs.existsSync(profileConfigPath('cindy', options))) return 'cindy';
  return 'default';
}

module.exports = {
  homeDir,
  pluginDataDir,
  settingsFilePath,
  runtimeFilePath,
  modelCacheFilePath,
  statusCacheFilePath,
  healthHistoryFilePath,
  hermesHome,
  profileDir,
  profileConfigPath,
  profilesRoot,
  installsRoot,
  hermesExecutableCandidates,
  cindyDataDirs,
  cindyDbCandidates,
  SCRATCH_PROFILE_RE,
  isScratchProfileName,
  listHermesProfiles,
  detectDefaultProfile,
};
