// SRE metrics from inf-grafana metric-naming.md, sent over OTLP to VictoriaMetrics.
// Names are the final VictoriaMetrics names; `service` comes from the resource.

import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { createNoopMeter } from '@opentelemetry/api';

export const LATENCY_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
export const TASK_STATUSES = ['success', 'failure', 'timeout', 'skipped'];
const METER_NAME = '@bizshuk/nodejssdk/obs';

let provider = null;
let instruments = null;

export function startMetrics(settings) {
  if (provider || !settings.metricsEndpoint) return;
  const exportIntervalMillis = settings.exportIntervalMs;
  provider = new MeterProvider({
    resource: resourceFromAttributes({ service: settings.service, ...settings.attributes }),
    readers: [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter({ url: settings.metricsEndpoint }),
        exportIntervalMillis,
        exportTimeoutMillis: Math.min(exportIntervalMillis, 30000),
      }),
    ],
  });
  const m = provider.getMeter(METER_NAME);
  const startTime = Date.now() / 1000;
  m.createObservableGauge('service_build_info').addCallback((r) =>
    r.observe(1, { version: settings.version, commit: settings.commit }),
  );
  m.createObservableGauge('service_start_time_seconds').addCallback((r) => r.observe(startTime));
  instruments = {
    httpRequests: m.createCounter('http_server_requests_total'),
    httpDuration: m.createHistogram('http_server_request_duration_seconds', {
      advice: { explicitBucketBoundaries: LATENCY_BUCKETS },
    }),
    taskRuns: m.createCounter('task_runs_total'),
    taskDuration: m.createHistogram('task_run_duration_seconds', {
      advice: { explicitBucketBoundaries: LATENCY_BUCKETS },
    }),
    taskLastSuccess: m.createGauge('task_last_success_timestamp_seconds'),
    taskInterval: m.createGauge('task_interval_seconds'),
    startTime,
  };
}

export async function stopMetrics() {
  const p = provider;
  provider = null;
  instruments = null;
  if (p) await p.shutdown();
}

// Meter for business metrics; a noop meter until start() enables metrics.
export function meter(name = METER_NAME) {
  return provider ? provider.getMeter(name) : createNoopMeter();
}

// Records one handled HTTP request. `route` is the template path, never the raw URL;
// use 'unmatched' for requests no route handled.
export function recordHTTP(method, route, statusCode, durationSeconds) {
  if (!instruments) return;
  const m = String(method).toUpperCase();
  instruments.httpRequests.add(1, { method: m, route, status_code: Number(statusCode) });
  instruments.httpDuration.record(durationSeconds, { method: m, route });
}

// Declares a task in a long-running process. Sends last success = process start time,
// so a fresh deploy does not alert as a missed run.
export function registerTask(task, intervalSeconds) {
  if (!instruments) return;
  instruments.taskLastSuccess.record(instruments.startTime, { task });
  if (intervalSeconds > 0) instruments.taskInterval.record(intervalSeconds, { task });
}

// Records one finished task run in a long-running process.
export function recordTask(task, status, durationSeconds) {
  if (!TASK_STATUSES.includes(status)) {
    throw new Error(`recordTask: status must be one of ${TASK_STATUSES.join('/')}, got "${status}"`);
  }
  if (!instruments) return;
  instruments.taskRuns.add(1, { task, status });
  instruments.taskDuration.record(durationSeconds, { task });
  if (status === 'success') instruments.taskLastSuccess.record(Date.now() / 1000, { task });
}
