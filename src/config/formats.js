// Decode and encode the three plain config formats: dotenv, JSON, YAML.
import fs from 'node:fs';
import YAML from 'yaml';

const ENV_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;

/** Decode a dotenv document into a flat map; malformed lines are skipped. */
export function parseEnv(data) {
  const out = {};
  for (const raw of String(data).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = ENV_LINE.exec(line);
    if (!m) continue;
    let value = m[2].trim();
    if (value.length >= 2 && value[0] === value.at(-1) && (value[0] === '"' || value[0] === "'")) {
      value = value.slice(1, -1);
    }
    out[m[1]] = value;
  }
  return out;
}

function renderEnvValue(v) {
  if (typeof v === 'string') {
    return /[ \t#"']/.test(v) ? `"${v.replaceAll('"', '\\"')}"` : v;
  }
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return JSON.stringify(v);
}

/** Encode a flat map as dotenv, keys sorted, file mode 0600. */
export function writeEnv(path, m) {
  const body = Object.keys(m).sort().map((k) => `${k}=${renderEnvValue(m[k])}\n`).join('');
  writePrivate(path, body);
}

// Copy s, calling visit(i) outside string literals; visit returns the index
// of the last character it consumed, or -1 to copy s[i] as is.
function scan(s, visit) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '"') {
      const start = i;
      for (i++; i < s.length && s[i] !== '"'; i++) if (s[i] === '\\') i++;
      out += s.slice(start, i + 1);
      continue;
    }
    const end = visit(i);
    if (end === -1) out += s[i];
    else i = end;
  }
  return out;
}

/**
 * Strip JSONC down to JSON: // and /* *\/ comments and trailing commas go,
 * string contents stay untouched. Mirrors gosdk encode.ToJSON.
 */
export function toJSON(data) {
  const s = String(data);
  const noComments = scan(s, (i) => {
    if (s[i] !== '/') return -1;
    if (s[i + 1] === '/') {
      const nl = s.indexOf('\n', i);
      return nl === -1 ? s.length : nl - 1;
    }
    if (s[i + 1] === '*') {
      const end = s.indexOf('*/', i + 2);
      return end === -1 ? s.length : end + 1;
    }
    return -1;
  });
  return scan(noComments, (i) => (noComments[i] === ',' && /^\s*[}\]]/.test(noComments.slice(i + 1)) ? i : -1));
}

/** Decode a settings document; JSONC (comments, trailing commas) accepted. */
export function parseJSON(data) {
  const json = toJSON(data);
  return json.trim() ? JSON.parse(json) : {};
}

export function writeJSON(path, m) {
  writePrivate(path, JSON.stringify(m, null, 2) + '\n');
}

export function parseYAML(data) {
  return YAML.parse(String(data)) ?? {};
}

export function writeYAML(path, m) {
  writePrivate(path, YAML.stringify(m, { sortMapEntries: true }));
}

function writePrivate(path, body) {
  fs.writeFileSync(path, body, { mode: 0o600 });
  fs.chmodSync(path, 0o600);
}
