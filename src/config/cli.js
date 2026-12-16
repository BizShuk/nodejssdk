// The "config" subcommand, the Node.js port of gosdk/cmd ConfigCmd.
//
// Nothing runs on import. The hosting service dispatches to it from its own
// entry point after config.init():
//
//   import * as config from '@bizshuk/nodejssdk/config';
//   import { registerDefault, runConfig } from '@bizshuk/nodejssdk/config/cli';
//
//   registerDefault('settings.json', fs.readFileSync(new URL('../config/example/settings.example.json', import.meta.url)));
//   await config.init({ appName: 'mysvc' });
//   if (process.argv[2] === 'config') process.exit(await runConfig(process.argv.slice(3)));
//
//   mysvc config                          merged view, each value with its source
//   mysvc config --files                  files searched and where each resolved
//   mysvc config --update a.b=1 --delete c [--file settings.json] [--local]
//   mysvc config default [--file F] [--force] [--dry-run] [--local]
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  allSettings,
  defaultValues,
  envName,
  fileLayers,
  getAppConfigDir,
  reload,
  sources,
} from './config.js';
import { parseEnv, parseJSON, parseYAML, writeEnv, writeJSON, writeYAML } from './formats.js';

export const LOCAL_SETTINGS_FILE = 'settings.local.json';

// The plain-text files this command may write; vault files need the vault tooling.
export const WRITABLE_FILES = [
  'config.yaml',
  'config.local.yaml',
  'settings.json',
  'settings.local.json',
  '.env',
  '.env.local',
];

const FORMATS = {
  yaml: { parse: parseYAML, write: writeYAML },
  json: { parse: parseJSON, write: writeJSON },
  env: { parse: parseEnv, write: writeEnv },
};

const formatOf = (name) => (name.endsWith('.yaml') ? 'yaml' : name.endsWith('.json') ? 'json' : 'env');
const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const USAGE = `Usage:
  config [--source] [--files]
  config [--update a.b=value]... [--add a.b=value]... [--delete a.b]...
         [--append a.b=value]... [--remove-from a.b=value]... [--file NAME] [--local]
  config default [--file NAME] [--force] [--dry-run] [--local]

Writable files: ${WRITABLE_FILES.join(', ')}`;

// ------------------------------------------------------------------ defaults

const registered = new Map();

function checkDefault(name, content) {
  if (!WRITABLE_FILES.includes(name)) throw new Error(`cannot register a default for ${name}: not one of ${WRITABLE_FILES.join(', ')}`);
  const text = Buffer.isBuffer(content) ? content.toString('utf8') : String(content);
  FORMATS[formatOf(name)].parse(text); // reject content the loader could not read
  return text;
}

const callerOrigin = () => new Error().stack.split('\n')[3]?.trim().replace(/^at\s+/, '') ?? 'unknown';

/**
 * Register the default content for one config file (normally config/example/*).
 * A second registration of the same file is an error: two modules disagreeing
 * about a default is a conflict only the host can settle; use setDefault to
 * override deliberately.
 */
export function registerDefault(name, content) {
  const text = checkDefault(name, content);
  const prev = registered.get(name);
  if (prev) throw new Error(`default config for ${name} already registered at ${prev.origin}: use setDefault to override it deliberately`);
  registered.set(name, { text, origin: callerOrigin() });
}

/** Register default content, replacing any earlier registration (last writer wins). */
export function setDefault(name, content) {
  registered.set(name, { text: checkDefault(name, content), origin: callerOrigin() });
}

export const registeredDefaults = () => [...registered.keys()].sort();

// ---------------------------------------------------------------- dispatcher

/** Run the config command with argv (after "config"); resolves to an exit code. */
export async function runConfig(argv, { stdout = process.stdout, stderr = process.stderr } = {}) {
  try {
    const out = argv[0] === 'default' ? runDefault(argv.slice(1)) : runMain(argv);
    stdout.write(out);
    return 0;
  } catch (err) {
    stderr.write(`config: ${err.message}\n`);
    return 1;
  }
}

function runMain(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      source: { type: 'boolean' },
      files: { type: 'boolean' },
      update: { type: 'string', multiple: true },
      add: { type: 'string', multiple: true },
      delete: { type: 'string', multiple: true },
      append: { type: 'string', multiple: true },
      'remove-from': { type: 'string', multiple: true },
      file: { type: 'string', default: LOCAL_SETTINGS_FILE },
      local: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return USAGE + '\n';
  if (positionals.length) throw new Error(`unknown subcommand "${positionals[0]}"\n${USAGE}`);

  const updates = [...(values.update ?? []), ...(values.add ?? [])];
  const ops = { updates, deletes: values.delete ?? [], appends: values.append ?? [], removes: values['remove-from'] ?? [] };
  if (Object.values(ops).every((l) => !l.length)) {
    return values.files ? renderSources() : renderShow(values.source);
  }
  return apply(ops, values.file, values.local);
}

// ---------------------------------------------------------------------- show

function flatten(m, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(m)) {
    const key = prefix + k;
    if (isMap(v) && Object.keys(v).length) flatten(v, key + '.', out);
    else out[key] = v;
  }
  return out;
}

const fmt = (v) => (typeof v === 'string' ? v : JSON.stringify(v));

function table(rows) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i]))).join('  ')).join('\n') + '\n';
}

function renderShow(withOverridden) {
  const layers = fileLayers().map((l) => ({ label: l.path, values: flatten(l.data) }));
  const defaults = flatten(defaultValues() ?? {});
  const rows = [['KEY', 'VALUE', 'SOURCE']];
  for (const [key, value] of Object.entries(flatten(allSettings())).sort(([a], [b]) => a.localeCompare(b))) {
    // Files beat OS env, OS env beats the default value.
    const hits = layers.filter((l) => Object.hasOwn(l.values, key)).map((l) => ({ label: l.label, value: l.values[key] }));
    const env = process.env[envName(key)];
    const chain = [
      ...(Object.hasOwn(defaults, key) ? [{ label: 'default', value: defaults[key] }] : []),
      ...(env !== undefined ? [{ label: `env ${envName(key)}`, value: env }] : []),
      ...hits,
    ];
    const winner = chain.at(-1) ?? { label: 'set()' };
    rows.push([key, fmt(value), winner.label]);
    if (withOverridden) {
      for (const o of chain.slice(0, -1).reverse()) rows.push(['', `  overrode ${fmt(o.value)}`, o.label]);
    }
  }
  return rows.length === 1 ? '(no configuration keys)\n' : table(rows);
}

function renderSources() {
  const rows = [['FILE', 'LAYER', 'PATH']];
  for (const s of sources()) rows.push([s.name, s.layer, s.path || '(not found)']);
  return table(rows);
}

// --------------------------------------------------------------------- write

function targetPath(name, local) {
  if (!WRITABLE_FILES.includes(name)) throw new Error(`cannot write ${name}: choose one of ${WRITABLE_FILES.join(', ')}`);
  const dir = local ? '.' : getAppConfigDir() || '.';
  return path.resolve(dir, name);
}

function readFile(file, name) {
  return fs.existsSync(file) ? FORMATS[formatOf(name)].parse(fs.readFileSync(file, 'utf8')) ?? {} : {};
}

function parseValue(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function splitAssignment(s) {
  const i = s.indexOf('=');
  if (i <= 0) throw new Error(`expected key=value, got "${s}"`);
  return [s.slice(0, i), s.slice(i + 1)];
}

// Walk to the parent map of key, creating missing levels; a scalar in the way is an error.
function parentOf(m, key, create) {
  const parts = key.split('.');
  let cur = m;
  for (const [i, p] of parts.slice(0, -1).entries()) {
    if (!Object.hasOwn(cur, p)) {
      if (!create) return null;
      cur[p] = {};
    } else if (!isMap(cur[p])) {
      throw new Error(`cannot use ${key}: ${parts.slice(0, i + 1).join('.')} is ${fmt(cur[p])}, not an object`);
    }
    cur = cur[p];
  }
  return [cur, parts.at(-1)];
}

function hasPath(m, key) {
  let cur = m;
  for (const p of key.split('.')) {
    if (!isMap(cur) || !Object.hasOwn(cur, p)) return false;
    cur = cur[p];
  }
  return true;
}

// Apply every change to a copy; the file is written once, only if all succeed.
function apply({ updates, deletes, appends, removes }, name, local) {
  const file = targetPath(name, local);
  const flat = formatOf(name) === 'env';
  if (flat && appends.length + removes.length) throw new Error(`--append and --remove-from need an array; ${name} is flat`);
  const data = structuredClone(readFile(file, name));
  const keyOf = (k) => (flat ? envName(k) : k);
  const lines = [];

  for (const u of updates) {
    const [key, raw] = splitAssignment(u);
    const value = flat ? raw : parseValue(raw);
    const [parent, leaf] = parentOf(data, keyOf(key), true);
    const verb = Object.hasOwn(parent, leaf) ? 'updated' : 'added';
    parent[leaf] = value;
    lines.push(`${verb.padEnd(8)}${keyOf(key)} = ${fmt(value)}`);
  }
  for (const key of deletes) {
    const loc = parentOf(data, keyOf(key), false);
    if (loc && Object.hasOwn(loc[0], loc[1])) {
      delete loc[0][loc[1]];
      lines.push(`deleted ${keyOf(key)}`);
    } else {
      lines.push(`absent  ${keyOf(key)} (nothing to delete)`);
    }
  }
  for (const a of appends) {
    const [key, value] = splitAssignment(a);
    const [parent, leaf] = parentOf(data, key, true);
    if (!Object.hasOwn(parent, leaf)) parent[leaf] = [];
    if (!Array.isArray(parent[leaf])) throw new Error(`cannot append to ${key}: it is ${fmt(parent[leaf])}, not an array`);
    parent[leaf].push(value);
    lines.push(`appended ${key} += ${value}`);
  }
  for (const r of removes) {
    const [key, value] = splitAssignment(r);
    const loc = parentOf(data, key, false);
    const arr = loc && Object.hasOwn(loc[0], loc[1]) ? loc[0][loc[1]] : undefined;
    if (arr !== undefined && !Array.isArray(arr)) throw new Error(`cannot remove from ${key}: it is ${fmt(arr)}, not an array`);
    const i = (arr ?? []).findIndex((el) => fmt(el) === value);
    if (i === -1) {
      lines.push(`absent  ${key} has no ${value}`);
    } else {
      arr.splice(i, 1);
      lines.push(`removed ${key} -= ${value}`);
    }
  }

  fs.mkdirSync(path.dirname(file), { recursive: true });
  FORMATS[formatOf(name)].write(file, data);
  reload();

  // A file later in the chain that still sets the key hides this write.
  const order = sources().map((s) => s.name);
  const above = fileLayers().filter((l) => order.indexOf(l.name) > order.indexOf(name));
  for (const key of [...updates, ...appends, ...removes].map((u) => splitAssignment(u)[0])) {
    for (const l of above) {
      if (hasPath(l.data, key.toLowerCase()) || Object.hasOwn(l.data, envName(key).toLowerCase())) {
        lines.push(`warning ${key} is still overridden by ${l.path}`);
      }
    }
  }
  return `${file}\n${lines.map((l) => `  ${l}`).join('\n')}\n`;
}

// ------------------------------------------------------------------- backup

export const DEFAULT_BACKUP_KEEP = 5;

const stamp = (d) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

/**
 * Copy file to <file>.bak, first rotating an existing .bak to
 * <file>.bak.<YYYYMMDD-HHMMSS> (its mtime); keep caps the total backups.
 */
export function backupFile(file, keep = DEFAULT_BACKUP_KEEP) {
  if (!fs.existsSync(file)) return '';
  const bak = `${file}.bak`;
  if (fs.existsSync(bak)) {
    const base = `${bak}.${stamp(fs.statSync(bak).mtime)}`;
    let dated = base;
    for (let n = 1; fs.existsSync(dated); n++) dated = `${base}-${n}`;
    fs.renameSync(bak, dated);
  }
  fs.copyFileSync(file, bak);
  const { mtime } = fs.statSync(file);
  fs.utimesSync(bak, mtime, mtime);

  const dir = path.dirname(file);
  const prefix = `${path.basename(bak)}.`;
  const dated = fs.readdirSync(dir).filter((n) => n.startsWith(prefix)).sort();
  for (const old of dated.slice(0, Math.max(0, dated.length - (keep - 1)))) fs.rmSync(path.join(dir, old));
  return bak;
}

// ------------------------------------------------------------------- default

function runDefault(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      file: { type: 'string' },
      force: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      local: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return USAGE + '\n';
  if (positionals.length) throw new Error(`unexpected argument "${positionals[0]}"`);
  // Without an app dir the file would land in whatever cwd the operator stands in.
  if (!values.local && !getAppConfigDir()) {
    throw new Error('no app config dir: call config.init({ appName }) first, or pass --local');
  }

  const names = values.file ? [values.file] : registeredDefaults();
  if (!names.length) return 'this application registers no default configuration\n';

  const lines = [];
  for (const name of names) {
    if (!registered.has(name)) {
      lines.push(`${name}: no default registered (registered: ${registeredDefaults().join(', ') || 'none'}), skipped`);
      continue;
    }
    lines.push(writeDefault(name, targetPath(name, values.local), values.force, values['dry-run']));
  }
  return lines.join('\n') + '\n';
}

function addMissing(dst, seed, prefix, added) {
  for (const [k, v] of Object.entries(seed)) {
    if (!Object.hasOwn(dst, k)) {
      dst[k] = v;
      added.push(prefix + k);
    } else if (isMap(v) && isMap(dst[k])) {
      addMissing(dst[k], v, `${prefix}${k}.`, added);
    }
  }
}

function writeDefault(name, file, force, dryRun) {
  const content = registered.get(name).text;
  const mode = formatOf(name) === 'env' ? 0o600 : 0o644;
  const prefix = dryRun ? '(dry-run) ' : '';

  if (!fs.existsSync(file) || force) {
    const verb = fs.existsSync(file) ? 'replaced' : 'created';
    if (!dryRun) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (verb === 'replaced') backupFile(file);
      fs.writeFileSync(file, content, { mode });
      fs.chmodSync(file, mode);
    }
    return `${prefix}${verb} ${file}`;
  }

  const { parse, write } = FORMATS[formatOf(name)];
  const current = parse(fs.readFileSync(file, 'utf8')) ?? {};
  const added = [];
  addMissing(current, parse(content) ?? {}, '', added);
  if (!added.length) return `${prefix}up to date ${file}`;
  if (!dryRun) {
    backupFile(file);
    write(file, current);
    if (mode !== 0o600) fs.chmodSync(file, mode);
  }
  return `${prefix}merged ${file}\n${added.map((k) => `  added ${k}`).join('\n')}`;
}
