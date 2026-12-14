// Structured logs: one JSON line to stdout per call, and batched pushes to Loki
// (stream label `service` only; level, msg, trace_id stay in the JSON body).

import { format } from 'node:util';
import { currentTraceId } from './tracing.js';

export const LEVELS = { DEBUG: 10, INFO: 20, WARN: 30, ERROR: 40 };
const FLUSH_INTERVAL_MS = 1000;
const MAX_BATCH = 100;
const MAX_BUFFER = 10000;

let minLevel = LEVELS.INFO;
let out = (line) => process.stdout.write(`${line}\n`);
let loki = null; // { url, service, buffer, timer, failing }
let savedConsole = null;
const CONSOLE_LEVELS = { debug: 'DEBUG', log: 'INFO', info: 'INFO', warn: 'WARN', error: 'ERROR' };
// Node prints process warnings ("(node:1) [DEP0169] DeprecationWarning: ...") through console.error.
const NODE_WARNING = /^\(node:\d+\) (?:\[\w+\] )?\w*Warning:/;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
}

// Routes console.debug/log/info/warn/error through emit(); a trailing plain object becomes attrs.
function captureConsole() {
  if (savedConsole) return;
  savedConsole = {};
  for (const [method, level] of Object.entries(CONSOLE_LEVELS)) {
    savedConsole[method] = console[method];
    console[method] = (...args) => {
      const attrs = args.length > 1 && isPlainObject(args.at(-1)) ? args.pop() : {};
      const msg = format(...args);
      emit(level === 'ERROR' && NODE_WARNING.test(msg) ? 'WARN' : level, msg, attrs);
    };
  }
}

function restoreConsole() {
  if (!savedConsole) return;
  Object.assign(console, savedConsole);
  savedConsole = null;
}

function levelFromEnv(raw) {
  const name = (raw ?? '').trim().toUpperCase();
  return LEVELS[name === 'WARNING' ? 'WARN' : name] ?? LEVELS.INFO;
}

export function startLogs(settings, env = process.env) {
  minLevel = levelFromEnv(env.LOG_LEVEL);
  captureConsole();
  if (loki || !settings.logsEndpoint) return;
  loki = { url: settings.logsEndpoint, service: settings.service, buffer: [], timer: null, failing: false };
  loki.timer = setInterval(() => void flush(), FLUSH_INTERVAL_MS);
  loki.timer.unref();
}

export async function stopLogs() {
  restoreConsole();
  if (!loki) return;
  clearInterval(loki.timer);
  await flush();
  loki = null;
}

// Replaces stdout as the local sink (tests, or a service with its own writer).
export function setOutput(fn) {
  out = fn;
}

async function flush() {
  const l = loki;
  if (!l || l.buffer.length === 0) return;
  const values = l.buffer.splice(0, l.buffer.length);
  const body = JSON.stringify({ streams: [{ stream: { service: l.service }, values }] });
  try {
    const res = await fetch(l.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    l.failing = false;
  } catch (err) {
    if (!l.failing) {
      l.failing = true;
      process.stderr.write(
        `${JSON.stringify({ level: 'WARN', msg: 'loki push failed', url: l.url, service: l.service, dropped: values.length, error: String(err?.cause ?? err) })}\n`,
      );
    }
  }
}

function emit(level, msg, attrs) {
  if (LEVELS[level] < minLevel) return;
  const now = new Date();
  const record = { time: now.toISOString(), level, msg, ...attrs };
  const traceId = currentTraceId();
  if (traceId) record.trace_id = traceId;
  const line = JSON.stringify(record);
  out(line);
  if (!loki) return;
  if (loki.buffer.length >= MAX_BUFFER) loki.buffer.shift();
  loki.buffer.push([`${BigInt(now.getTime()) * 1000000n}`, line]);
  if (loki.buffer.length >= MAX_BATCH) void flush();
}

export const log = {
  debug: (msg, attrs = {}) => emit('DEBUG', msg, attrs),
  info: (msg, attrs = {}) => emit('INFO', msg, attrs),
  warn: (msg, attrs = {}) => emit('WARN', msg, attrs),
  error: (msg, attrs = {}) => emit('ERROR', msg, attrs),
};
