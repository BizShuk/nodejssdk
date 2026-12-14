// Resolves observability settings from the environment.
//
// Endpoints default to the workspace backends (VictoriaMetrics, Tempo, Loki on liva).
// An endpoint env var set to an empty string turns that signal off;
// OTEL_SDK_DISABLED=true turns everything off.

export const DEFAULT_METRICS_ENDPOINT = 'https://victoriametrics.local:8428/opentelemetry/v1/metrics';
export const DEFAULT_TRACES_ENDPOINT = 'https://tempo.local:4318/v1/traces';
export const DEFAULT_LOGS_ENDPOINT = 'https://loki.local:3100/loki/api/v1/push';
export const DEFAULT_EXPORT_INTERVAL_MS = 15000;
export const UNKNOWN_SERVICE = 'unknown';

function endpoint(name, fallback, env) {
  const v = env[name];
  if (v === undefined) return fallback;
  return v.trim();
}

// Parses OTEL_RESOURCE_ATTRIBUTES ("k1=v1,k2=v2", values percent-encoded).
export function parseResourceAttributes(raw = '') {
  const attrs = {};
  for (const pair of raw.split(',')) {
    const i = pair.indexOf('=');
    if (i <= 0) continue;
    const key = pair.slice(0, i).trim();
    const value = pair.slice(i + 1).trim();
    if (!key || !value) continue;
    try {
      attrs[key] = decodeURIComponent(value);
    } catch {
      attrs[key] = value;
    }
  }
  return attrs;
}

export function resolveSettings(env = process.env) {
  const disabled = (env.OTEL_SDK_DISABLED ?? '').trim().toLowerCase() === 'true';
  const attributes = parseResourceAttributes(env.OTEL_RESOURCE_ATTRIBUTES);
  const interval = Number.parseInt(env.OTEL_METRIC_EXPORT_INTERVAL ?? '', 10);
  return {
    disabled,
    service: attributes.service || env.OTEL_SERVICE_NAME || UNKNOWN_SERVICE,
    attributes,
    metricsEndpoint: disabled ? '' : endpoint('OTEL_EXPORTER_OTLP_METRICS_ENDPOINT', DEFAULT_METRICS_ENDPOINT, env),
    tracesEndpoint: disabled ? '' : endpoint('OTEL_EXPORTER_OTLP_TRACES_ENDPOINT', DEFAULT_TRACES_ENDPOINT, env),
    logsEndpoint: disabled ? '' : endpoint('LOKI_PUSH_URL', DEFAULT_LOGS_ENDPOINT, env),
    exportIntervalMs: interval > 0 ? interval : DEFAULT_EXPORT_INTERVAL_MS,
    version: env.BUILD_VERSION || 'dev',
    commit: env.BUILD_COMMIT || 'unknown',
  };
}
