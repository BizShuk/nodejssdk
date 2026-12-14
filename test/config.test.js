import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as config from '../src/config/index.js';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const ENV_KEYS = ['VAULT_PASSWORD', 'VAULT_TOKEN', 'VAULT_DEVICE_KEY_FILE', 'PROFILE', 'SERVER_PORT', 'LOG_LEVEL', 'XDG_CONFIG_HOME'];
let tmp;
let savedEnv;
const cwd = process.cwd();

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nodejssdk-')));
  process.chdir(tmp);
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.XDG_CONFIG_HOME = path.join(tmp, 'xdg');
  config.resetForTests();
  config.setLogger({ debug() {}, warn() {} });
});

afterEach(() => {
  process.chdir(cwd);
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

function write(p, body) {
  fs.mkdirSync(path.dirname(path.resolve(p)), { recursive: true });
  fs.writeFileSync(p, body);
}

test('precedence chain', async () => {
  write('config.yaml', 'a: yaml\nb: yaml\nc: yaml\nd: yaml\n');
  write('settings.json', '{"b": "json", "c": "json", "d": "json"}');
  write('.env', 'C=env\nD=env\n');
  write('.env.local', 'D=local\n');
  await config.init({ defaultValue: '{"a": "def", "z": "def"}' });
  assert.deepEqual(['a', 'b', 'c', 'd', 'z'].map((k) => config.get(k)), ['yaml', 'json', 'env', 'local', 'def']);
});

test('file beats env, env beats default', async () => {
  write('settings.json', '{"server": {"port": 9000}}');
  process.env.SERVER_PORT = '7000';
  process.env.LOG_LEVEL = 'debug';
  await config.init({ defaultValue: { log_level: 'info', server: { host: 'x' } } });
  assert.equal(config.getInt('server.port'), 9000);
  assert.equal(config.getString('LOG_LEVEL'), 'debug');
  const s = config.allSettings();
  assert.deepEqual(s.server, { port: 9000, host: 'x' });
  assert.equal(s.log_level, 'debug');
});

test('app dir search and local override', async () => {
  write(path.join(tmp, 'xdg/myapp/settings.json'), '{"k": "app"}');
  write('settings.local.json', '{"k": "cwd-local"}');
  await config.init({ appName: 'myapp' });
  assert.equal(config.getAppConfigDir(), path.join(tmp, 'xdg/myapp'));
  assert.equal(config.get('k'), 'cwd-local');
  const srcs = Object.fromEntries(config.sources().map((s) => [s.name, s.path]));
  assert.ok(srcs['settings.json'].endsWith('xdg/myapp/settings.json'));
  assert.equal(srcs['config.yaml'], '');
});

test('forced config dir', async () => {
  await config.init({ appName: 'myapp', configDir: path.join(tmp, 'forced') });
  assert.equal(config.getAppConfigDir(), path.join(tmp, 'forced'));
  const forced = path.join(tmp, 'forced');
  for (const [name, fn] of Object.entries({
    logs: config.getAppLogsDir, data: config.getAppDataDir, secrets: config.getAppSecretsDir,
    assets: config.getAppAssetsDir, run: config.getAppRunDir, tmp: config.getAppTmpDir,
    backup: config.getAppBackupDir,
  })) assert.equal(fn(), path.join(forced, name));
  assert.equal(config.getAppName(), 'myapp');
  await config.init({ appName: 'myapp' });
  assert.equal(config.getConfigDir(), '');
});

test('envName and profile', () => {
  assert.equal(config.envName('db.mysql.host'), 'DB_MYSQL_HOST');
  assert.equal(config.isProduction(), false);
  process.env.PROFILE = 'Prod';
  assert.equal(config.isProduction(), true);
});

test('formats roundtrip', () => {
  const p = path.join(tmp, 'x.env');
  config.writeEnv(p, { B: 'has space', A: 1, C: true });
  assert.equal(fs.readFileSync(p, 'utf8'), 'A=1\nB="has space"\nC=true\n');
  assert.deepEqual(config.parseEnv(fs.readFileSync(p, 'utf8')), { A: '1', B: 'has space', C: 'true' });
  assert.deepEqual(config.parseEnv("export X='y'\nbad line\n# c\n"), { X: 'y' });
  config.writeYAML(path.join(tmp, 'c.yaml'), { a: { b: 1 } });
  assert.deepEqual(config.parseYAML(fs.readFileSync(path.join(tmp, 'c.yaml'), 'utf8')), { a: { b: 1 } });
  assert.equal(fs.statSync(p).mode & 0o777, 0o600);
});

test('vault password layer', async () => {
  fs.copyFileSync(path.join(FIX, 'env.vault'), '.env.vault');
  write('.env.local', 'DB_PASSWORD=override\n');
  await config.init();
  assert.equal(config.get('api_secret'), undefined);
  process.env.VAULT_PASSWORD = 'test-password';
  await config.init();
  assert.equal(config.getString('API_SECRET'), 's3cret value');
  assert.equal(config.get('db_password'), 'override');
});

test('vault token and errors', async () => {
  const data = fs.readFileSync(path.join(FIX, 'env.vault'));
  const key = fs.readFileSync(path.join(FIX, 'device.key'));
  const token = fs.readFileSync(path.join(FIX, 'token.txt'), 'utf8');
  const { vault } = config;
  assert.equal(vault.openWithToken(data, key, token).DB_PASSWORD, 'pw123');
  assert.throws(() => vault.openWithToken(data, Buffer.alloc(32), token), vault.BadToken);
  assert.throws(() => vault.openVault(data, 'nope'), vault.WrongPassword);
  assert.throws(() => vault.openVault('{}', 'x'), vault.BadFormat);

  fs.copyFileSync(path.join(FIX, 'env.vault'), '.env.vault');
  process.env.VAULT_DEVICE_KEY_FILE = path.join(FIX, 'device.key');
  process.env.VAULT_TOKEN = token;
  await config.init();
  assert.equal(config.get('api_secret'), 's3cret value');
});

test('watch reload', async () => {
  config.watchOptions.pollIntervalMs = 50;
  write('settings.json', '{"k": 1}');
  const seen = [];
  config.registerReloadCallback('t', (err) => seen.push(err));
  await config.init({ watch: true });
  try {
    assert.throws(() => config.startWatch(), config.WatcherAlreadyRunning);
    write('settings.json', '{"k": 2}');
    const future = new Date(Date.now() + 2000);
    fs.utimesSync('settings.json', future, future);
    const deadline = Date.now() + 3000;
    while (config.get('k') !== 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    assert.equal(config.get('k'), 2);
    assert.equal(seen[0], null);
  } finally {
    config.stopWatch();
    config.unregisterReloadCallback('t');
  }
});
