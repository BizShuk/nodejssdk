// Reload config when a known config file changes (mtime polling, no deps).
import fs from 'node:fs';
import path from 'node:path';
import { KNOWN_CONFIG_FILES, reload, searchPaths } from './config.js';

export const watchOptions = { pollIntervalMs: 500 };

const callbacks = new Map();
let timer = null;

export class WatcherAlreadyRunning extends Error {}
export class WatcherNotRunning extends Error {}

/** @param {(err: Error|null) => void} cb */
export function registerReloadCallback(name, cb) {
  callbacks.set(name, cb);
}

export function unregisterReloadCallback(name) {
  callbacks.delete(name);
}

function snapshot() {
  const parts = [];
  for (const d of searchPaths()) {
    for (const n of KNOWN_CONFIG_FILES) {
      const p = path.join(d, n);
      try {
        parts.push(`${p}:${fs.statSync(p).mtimeMs}`);
      } catch {
        // absent
      }
    }
  }
  return parts.join('|');
}

function invokeAll(err) {
  for (const [name, cb] of callbacks) {
    try {
      cb(err);
    } catch (e) {
      console.error('config reload callback failed', { name, err: String(e) });
    }
  }
}

export function startWatch() {
  if (timer) throw new WatcherAlreadyRunning('config watcher is already running');
  let last = snapshot();
  timer = setInterval(() => {
    const cur = snapshot();
    if (cur === last) return;
    last = cur;
    let err = null;
    try {
      reload();
    } catch (e) {
      err = e;
    }
    invokeAll(err);
  }, watchOptions.pollIntervalMs);
  timer.unref();
}

export function stopWatch() {
  if (!timer) throw new WatcherNotRunning('config watcher is not running');
  clearInterval(timer);
  timer = null;
}
