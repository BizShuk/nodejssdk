// Read-side of the gosdk `.env.vault` format (ENV-VAULT-2).
//
// Files are written by gosdk's `config vault` command; this module only opens
// them, by master password (scrypt KEK) or by device-bound token (HKDF).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MAGIC = 'ENV-VAULT-2';
export const TOKEN_INFO = 'gosdk-vault-token-v1';
export const DEVICE_KEY_ENV = 'VAULT_DEVICE_KEY_FILE';
export const DEVICE_KEY_FILE = 'vault-device.key';
const KEY_LEN = 32;
const NONCE_LEN = 12;
const TAG_LEN = 16;
const EXP_LEN = 8;
const DEK_AAD = '__dek__';

export class VaultError extends Error {}
export class WrongPassword extends VaultError {}
export class BadToken extends VaultError {}
export class TokenExpired extends VaultError {}
export class BadFormat extends VaultError {}

function gcmOpen(key, nonce, sealed, aad) {
  const d = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  d.setAAD(aad);
  d.setAuthTag(sealed.subarray(sealed.length - TAG_LEN));
  return Buffer.concat([d.update(sealed.subarray(0, sealed.length - TAG_LEN)), d.final()]);
}

function unseal(key, aad, blob) {
  const raw = Buffer.from(blob, 'base64');
  if (raw.length < NONCE_LEN + TAG_LEN) throw new BadFormat('blob too short');
  try {
    return gcmOpen(key, raw.subarray(0, NONCE_LEN), raw.subarray(NONCE_LEN), Buffer.from(aad));
  } catch {
    throw new WrongPassword('wrong password or corrupt vault');
  }
}

function parse(data) {
  let f;
  try {
    f = JSON.parse(String(data));
  } catch {
    throw new BadFormat('not a vault file');
  }
  if (f?.magic !== MAGIC || !f.dek) throw new BadFormat('not a vault file');
  if (f.kdf?.name !== 'scrypt') throw new BadFormat(`unsupported kdf ${f.kdf?.name}`);
  return { f, salt: Buffer.from(f.salt, 'base64') };
}

function decryptAll(f, dek) {
  const out = {};
  for (const [k, blob] of Object.entries(f.secrets ?? {})) out[k] = unseal(dek, k, blob).toString();
  return out;
}

/** Decrypt every secret with the master password. */
export function openVault(data, password) {
  if (!password || password.length === 0) throw new VaultError('empty password');
  const { f, salt } = parse(data);
  const { n, r, p } = f.kdf;
  const kek = crypto.scryptSync(password, salt, KEY_LEN, { N: n, r, p, maxmem: 256 * 1024 * 1024 });
  return decryptAll(f, unseal(kek, DEK_AAD, f.dek));
}

export function tokenExpiry(token) {
  const raw = Buffer.from(token.trim(), 'base64url');
  if (raw.length < EXP_LEN) throw new BadToken('bad token');
  return new Date(Number(raw.readBigUInt64BE(0)) * 1000);
}

/** Decrypt every secret with a token issued for this device key. */
export function openWithToken(data, deviceKey, token) {
  if (!deviceKey || deviceKey.length !== KEY_LEN) throw new BadToken('no device key');
  const { f } = parse(data);
  const raw = Buffer.from(token.trim(), 'base64url');
  if (raw.length < EXP_LEN + NONCE_LEN + TAG_LEN) throw new BadToken('bad token');
  const expBytes = raw.subarray(0, EXP_LEN);
  const exp = raw.readBigUInt64BE(0);
  if (BigInt(Math.floor(Date.now() / 1000)) > exp) throw new TokenExpired(`token expired at ${exp}`);
  const tokenKey = Buffer.from(crypto.hkdfSync('sha256', deviceKey, Buffer.alloc(0), `${TOKEN_INFO}|${exp}`, KEY_LEN));
  let dek;
  try {
    dek = gcmOpen(tokenKey, raw.subarray(EXP_LEN, EXP_LEN + NONCE_LEN), raw.subarray(EXP_LEN + NONCE_LEN), expBytes);
  } catch {
    throw new BadToken('token does not match device key');
  }
  try {
    return decryptAll(f, dek);
  } catch (e) {
    if (e instanceof WrongPassword) throw new BadToken('token does not match vault');
    throw e;
  }
}

export function defaultDeviceKeyPath() {
  const p = (process.env[DEVICE_KEY_ENV] ?? '').trim();
  if (p) return p;
  const base = (process.env.XDG_CONFIG_HOME ?? '').trim() || path.join(os.homedir(), '.config');
  return path.join(base, 'gosdk', DEVICE_KEY_FILE);
}

export function loadDeviceKey(file = defaultDeviceKeyPath()) {
  let key;
  try {
    key = fs.readFileSync(file);
  } catch (e) {
    if (e.code === 'ENOENT') throw new BadToken(`no device key: ${file}`);
    throw e;
  }
  if (key.length !== KEY_LEN) throw new BadToken(`device key length ${key.length}, want ${KEY_LEN}`);
  return key;
}
