import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import * as config from '../src/config/index.js';
import { backupFile, registerDefault, runConfig, setDefault } from '../src/config/cli.js';

let tmp;
const cwd = process.cwd();
const savedXdg = process.env.XDG_CONFIG_HOME;

beforeEach(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nodejssdk-cli-')));
  process.chdir(tmp);
  process.env.XDG_CONFIG_HOME = path.join(tmp, 'xdg');
  delete process.env.SERVER_PORT;
  config.resetForTests();
  config.setLogger({ debug() {}, warn() {} });
  await config.init({ appName: 'svc', defaultValue: { server: { port: 80 } } });
});

afterEach(() => {
  process.chdir(cwd);
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = savedXdg;
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function run(argv) {
  let out = '';
  let err = '';
  const code = await runConfig(argv, { stdout: { write: (s) => (out += s) }, stderr: { write: (s) => (err += s) } });
  return { code, out, err };
}

const appFile = (n) => path.join(tmp, 'xdg', 'svc', n);

test('show reports the winning source per key', async () => {
  fs.writeFileSync('settings.json', '{"server":{"host":"h"}}');
  config.reload();
  const { code, out } = await run(['--source']);
  assert.equal(code, 0);
  assert.match(out, /server\.host\s+h\s+.*settings\.json/);
  assert.match(out, /server\.port\s+80\s+default/);
});

test('update writes settings.local.json in the app dir, typed', async () => {
  const { code } = await run(['--update', 'server.port=8080', '--update', 'name=x']);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(appFile('settings.local.json'), 'utf8')), { server: { port: 8080 }, name: 'x' });
  assert.equal(config.getInt('server.port'), 8080);
  await run(['--delete', 'name']);
  assert.deepEqual(JSON.parse(fs.readFileSync(appFile('settings.local.json'), 'utf8')), { server: { port: 8080 } });
});

test('update flattens keys for .env', async () => {
  await run(['--file', '.env', '--local', '--update', 'a.b=1']);
  assert.equal(fs.readFileSync('.env', 'utf8'), 'A_B=1\n');
});

test('refuses non-writable file', async () => {
  const { code, err } = await run(['--file', '.env.vault', '--update', 'a=1']);
  assert.equal(code, 1);
  assert.match(err, /cannot write/);
});

test('files lists the search', async () => {
  const { out } = await run(['--files']);
  assert.match(out, /settings\.local\.json\s+json\s+\(not found\)/);
});

test('default creates, then merges missing keys only', async () => {
  registerDefault('settings.json', '{"a":1,"b":{"c":2}}');
  assert.match((await run(['default'])).out, /created/);
  fs.writeFileSync(appFile('settings.json'), '{"a":9}');
  const { out } = await run(['default']);
  assert.match(out, /added b/);
  assert.deepEqual(JSON.parse(fs.readFileSync(appFile('settings.json'), 'utf8')), { a: 9, b: { c: 2 } });
  assert.match((await run(['default', '--dry-run'])).out, /up to date/);
});

test('settings.json accepts JSONC', async () => {
  fs.writeFileSync('settings.json', '{\n  // note\n  "a": "x//y", /* b */\n  "list": [1, 2,],\n}\n');
  config.reload();
  assert.equal(config.getString('a'), 'x//y');
  assert.deepEqual(config.get('list'), [1, 2]);
});

test('update reports added vs updated', async () => {
  assert.match((await run(['--update', 'a=1'])).out, /added\s+a = 1/);
  assert.match((await run(['--update', 'a=2'])).out, /updated\s+a = 2/);
});

test('append and remove-from work on arrays, reject .env', async () => {
  await run(['--append', 'tags=a', '--append', 'tags=b']);
  await run(['--remove-from', 'tags=a']);
  assert.deepEqual(JSON.parse(fs.readFileSync(appFile('settings.local.json'), 'utf8')).tags, ['b']);
  assert.equal((await run(['--file', '.env', '--append', 'tags=a'])).code, 1);
});

test('a failing change writes nothing', async () => {
  await run(['--update', 'a=1']);
  const { code, err } = await run(['--update', 'b=2', '--update', 'a.c=3']);
  assert.equal(code, 1);
  assert.match(err, /a is 1, not an object/);
  assert.deepEqual(JSON.parse(fs.readFileSync(appFile('settings.local.json'), 'utf8')), { a: 1 });
});

test('registerDefault rejects a second registration, setDefault overrides', () => {
  registerDefault('config.yaml', 'a: 1\n');
  assert.throws(() => registerDefault('config.yaml', 'a: 2\n'), /already registered/);
  setDefault('config.yaml', 'a: 2\n');
});

test('backupFile keeps at most 5 backups', () => {
  fs.writeFileSync('f.json', '{}');
  for (let i = 0; i < 8; i++) {
    const t = new Date(Date.UTC(2026, 0, 1, 0, 0, i));
    fs.utimesSync('f.json', t, t);
    backupFile('f.json');
  }
  const baks = fs.readdirSync('.').filter((n) => n.startsWith('f.json.bak'));
  assert.equal(baks.length, 5);
  assert.ok(baks.includes('f.json.bak'));
});
