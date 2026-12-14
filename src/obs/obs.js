// Lifecycle: start() turns on metrics, traces and Loki logs from the environment;
// shutdown() flushes and stops them.

import { startLogs, stopLogs } from './log.js';
import { startMetrics, stopMetrics } from './metrics.js';
import { resolveSettings } from './settings.js';
import { startTracing, stopTracing } from './tracing.js';

let current = null;

// Starts every signal whose endpoint resolves to a non-empty value. Safe to call twice.
export function start(env = process.env) {
  if (current) return current;
  const settings = resolveSettings(env);
  startMetrics(settings);
  startTracing(settings);
  startLogs(settings, env);
  current = settings;
  return settings;
}

// Flushes pending metrics, spans and log lines, then stops all signals.
export async function shutdown() {
  if (!current) return;
  current = null;
  await Promise.all([stopMetrics(), stopTracing(), stopLogs()]);
}
