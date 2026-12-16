// Layered configuration, the Node.js port of gosdk/config.
//
// Precedence, low to high (later wins):
//
//   defaultValue < OS env < config.yaml < config.local.yaml
//     < settings.json < settings.local.json
//     < .env < .env.vault < .env.local.vault < .env.local
//
// Files beat OS env; env only fills keys no file sets. Keys are
// case-insensitive (stored lower-case), nested keys use dots:
// get('server.port'). The env name for a key is envName(key): SERVER_PORT.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEnv, parseJSON, parseYAML } from './formats.js';
import { loadDeviceKey, openVault, openWithToken } from './vault.js';

export const LAYER_DEFAULT = 'default';
export const VAULT_PASSWORD_ENV = 'VAULT_PASSWORD';
export const VAULT_TOKEN_ENV = 'VAULT_TOKEN';
export const VAULT_FILE = '.env.vault';
export const VAULT_LOCAL_FILE = '.env.local.vault';
export const PROFILE_KEY = 'PROFILE';
export const PROFILE_PRODUCTION = 'production';
export const PROFILE_PRODUCTION_SHORT = 'prod';

// Every file the loader merges, lowest precedence first.
const SOURCE_CATALOG = [
  ['yaml', 'config.yaml'],
  ['yaml', 'config.local.yaml'],
  ['json', 'settings.json'],
  ['json', 'settings.local.json'],
  ['env', '.env'],
  ['vault', VAULT_FILE],
  ['vault', VAULT_LOCAL_FILE],
  ['env', '.env.local'],
];
const ALTERNATES = { 'config.yaml': 'config.yml', 'config.local.yaml': 'config.local.yml' };

export const KNOWN_CONFIG_FILES = new Set([...SOURCE_CATALOG.map(([, n]) => n), ...Object.values(ALTERNATES)]);

const MISSING = Symbol('missing');

const state = { appName: '', forcedDir: '', defaults: {}, files: {}, overrides: {} };

let logger = { debug() {}, warn: (...a) => console.warn(...a) };
/** Replace the logger (any object with debug/warn). */
export function setLogger(l) {
  logger = l;
}

// ---------------------------------------------------------------- key helpers

export function envName(key) {
  return key.replaceAll('.', '_').toUpperCase();
}

export function expandHome(p) {
  if (p === '~' || p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => (v === undefined ? v : structuredClone(v));

function lowerKeys(v) {
  if (!isMap(v)) return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k.toLowerCase(), lowerKeys(x)]));
}

function deepMerge(dst, src) {
  for (const [k, v] of Object.entries(src)) {
    if (isMap(v) && isMap(dst[k])) deepMerge(dst[k], v);
    else dst[k] = clone(v);
  }
  return dst;
}

function lookup(m, key) {
  let cur = m;
  for (const part of key.toLowerCase().split('.')) {
    if (!isMap(cur) || !Object.hasOwn(cur, part)) return MISSING;
    cur = cur[part];
  }
  return cur;
}

function assign(m, key, value) {
  const parts = key.toLowerCase().split('.');
  let cur = m;
  for (const part of parts.slice(0, -1)) {
    if (!isMap(cur[part])) cur[part] = {};
    cur = cur[part];
  }
  cur[parts.at(-1)] = value;
}

// ---------------------------------------------------------------- directories

function configBaseDir() {
  return (process.env.XDG_CONFIG_HOME ?? '').trim() || path.join(os.homedir(), '.config');
}

export const getAppName = () => state.appName;
export function setAppName(name) {
  state.appName = name;
}

/** The directory forced by setConfigDir / configDir, '' when derived. */
export const getConfigDir = () => state.forcedDir;

/** Force the app config dir; empty clears the override. */
export function setConfigDir(dir) {
  const d = (dir ?? '').trim();
  state.forcedDir = d ? expandHome(d) : '';
}

/** <XDG_CONFIG_HOME or ~/.config>/<appName>, or the forced dir; '' if neither. */
export function getAppConfigDir() {
  if (state.forcedDir) return state.forcedDir;
  return state.appName ? path.join(configBaseDir(), state.appName) : '';
}

export const getAppLogsDir = () => path.join(getAppConfigDir(), 'logs');
/** Persistent state (default.db, *.jsonl, state json). */
export const getAppDataDir = () => path.join(getAppConfigDir(), 'data');
/** Credentials that are not config sources (keys, OAuth tokens, cookies). */
export const getAppSecretsDir = () => path.join(getAppConfigDir(), 'secrets');
/** Images and other static media. */
export const getAppAssetsDir = () => path.join(getAppConfigDir(), 'assets');
/** Runtime files (lock, socket, pid), meaningless once the process exits. */
export const getAppRunDir = () => path.join(getAppConfigDir(), 'run');
/** Scratch space; may be deleted at any time. */
export const getAppTmpDir = () => path.join(getAppConfigDir(), 'tmp');
/** <file>.<YYYYMMDD-HHMMSS> backups, never kept in the config root. */
export const getAppBackupDir = () => path.join(getAppConfigDir(), 'backup');

export function searchPaths() {
  const dir = getAppConfigDir();
  return dir ? ['.', 'conf', dir] : ['.', 'conf'];
}

function find(dirs, names) {
  for (const d of dirs) {
    for (const n of names) {
      const p = path.join(d, n);
      try {
        if (fs.statSync(p).isFile()) return path.resolve(p);
      } catch {
        // not here
      }
    }
  }
  return '';
}

/** Every config file the loader reads, lowest precedence first. */
export function sources() {
  const dirs = searchPaths();
  return SOURCE_CATALOG.map(([layer, name]) => ({
    layer,
    name,
    path: find(dirs, ALTERNATES[name] ? [name, ALTERNATES[name]] : [name]),
  }));
}

// -------------------------------------------------------------------- loading

function loadVault(file) {
  const password = process.env[VAULT_PASSWORD_ENV] ?? '';
  const token = process.env[VAULT_TOKEN_ENV] ?? '';
  if (!password && !token) {
    logger.debug('vault layer skipped: no credential');
    return {};
  }
  const data = fs.readFileSync(file);
  return token ? openWithToken(data, loadDeviceKey(), token) : openVault(data, password);
}

const PARSERS = {
  yaml: (p) => parseYAML(fs.readFileSync(p, 'utf8')),
  json: (p) => parseJSON(fs.readFileSync(p, 'utf8')),
  env: (p) => parseEnv(fs.readFileSync(p, 'utf8')),
  vault: loadVault,
};

/** Every config file found and parsed, lowest precedence first: {layer, name, path, data}. */
export function fileLayers() {
  const out = [];
  for (const src of sources()) {
    if (!src.path) continue;
    try {
      out.push({ ...src, data: lowerKeys(PARSERS[src.layer](src.path) ?? {}) });
    } catch (err) {
      // one bad file must not stop the others
      logger.warn('failed to read config file', { file: src.name, path: src.path, layer: src.layer, err: String(err) });
    }
  }
  return out;
}

/** Merge every config file found in the search path by precedence. */
export function fileSettings() {
  const merged = {};
  for (const l of fileLayers()) deepMerge(merged, l.data);
  return merged;
}

/** Re-read every config file (used by the watcher). */
export function reload() {
  state.files = fileSettings();
}

/**
 * Load configuration. Call once at process start.
 *
 * @param {object} [opts]
 * @param {string} [opts.appName]   adds <XDG_CONFIG_HOME or ~/.config>/<appName> to the search path
 * @param {string} [opts.configDir] forces that directory instead (~ expanded); omitted clears it
 * @param {string|object} [opts.defaultValue] JSON string or object: lowest layer, re-applied every call
 * @param {boolean} [opts.watch]    reload on file change and fire registered callbacks
 */
export async function init({ appName, configDir, defaultValue, watch = false } = {}) {
  if (appName) setAppName(appName);
  setConfigDir(configDir);

  let defaults = {};
  if (defaultValue) {
    try {
      defaults = lowerKeys(typeof defaultValue === 'string' ? JSON.parse(defaultValue) : defaultValue);
    } catch (err) {
      logger.warn('invalid default config', { app: state.appName, err: String(err), configDir: getAppConfigDir() });
    }
  }
  state.defaults = defaults;
  state.overrides = {};
  reload();
  logger.debug('config loaded', { configDir: getAppConfigDir() });

  if (watch) {
    const { startWatch } = await import('./watcher.js');
    startWatch();
  }
}

export const defaultValues = () => (Object.keys(state.defaults).length ? clone(state.defaults) : null);

// -------------------------------------------------------------------- reading

/** Value for key: set() > files > OS env > defaultValue > fallback. */
export function get(key, fallback = undefined) {
  for (const layer of [state.overrides, state.files]) {
    const v = lookup(layer, key);
    if (v !== MISSING) return clone(v);
  }
  const env = process.env[envName(key)];
  if (env !== undefined) return env;
  const v = lookup(state.defaults, key);
  return v === MISSING ? fallback : clone(v);
}

export const isSet = (key) => get(key, MISSING) !== MISSING;

export function getString(key, fallback = '') {
  const v = get(key);
  if (v === undefined || v === null) return fallback;
  return typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v);
}

export function getInt(key, fallback = 0) {
  const n = Number.parseInt(get(key), 10);
  return Number.isNaN(n) ? fallback : n;
}

export function getFloat(key, fallback = 0) {
  const n = Number.parseFloat(get(key));
  return Number.isNaN(n) ? fallback : n;
}

export function getBool(key, fallback = false) {
  const v = get(key);
  if (v === undefined || v === null) return fallback;
  if (typeof v === 'boolean') return v;
  return ['1', 't', 'true', 'yes', 'y', 'on'].includes(String(v).trim().toLowerCase());
}

/** Highest layer, in memory only. */
export function set(key, value) {
  assign(state.overrides, key, value);
}

function applyEnv(m, prefix) {
  for (const [k, v] of Object.entries(m)) {
    const full = prefix + k;
    if (isMap(v)) applyEnv(v, full + '.');
    else if (process.env[envName(full)] !== undefined) m[k] = process.env[envName(full)];
  }
}

/** Merged view. OS env fills only keys some layer already defines. */
export function allSettings() {
  const merged = deepMerge(clone(state.defaults), state.files);
  applyEnv(merged, '');
  deepMerge(merged, state.files);
  return deepMerge(merged, state.overrides);
}

// -------------------------------------------------------------------- profile

/** True only when PROFILE is "production" or "prod" (case-insensitive). */
export function isProduction() {
  const profile = getString(PROFILE_KEY) || process.env[PROFILE_KEY] || '';
  return [PROFILE_PRODUCTION, PROFILE_PRODUCTION_SHORT].includes(profile.trim().toLowerCase());
}

export function resetForTests() {
  Object.assign(state, { appName: '', forcedDir: '', defaults: {}, files: {}, overrides: {} });
}
