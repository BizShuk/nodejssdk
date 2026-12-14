// Observability: metrics -> VictoriaMetrics, traces -> Tempo, logs -> Loki.
//
//   import * as obs from '@bizshuk/nodejssdk/obs';
//   obs.start();
//   obs.recordHTTP('GET', '/users/:id', 200, 0.012);
//   await obs.span('user.load', async () => repo.load(id));
//   obs.log.info('user loaded', { user_id: id });
//   await obs.shutdown();
export { start, shutdown } from './obs.js';
export { meter, recordHTTP, registerTask, recordTask, LATENCY_BUCKETS, TASK_STATUSES } from './metrics.js';
export { tracer, span, currentTraceId } from './tracing.js';
export { log, setOutput, LEVELS } from './log.js';
export {
  resolveSettings,
  DEFAULT_METRICS_ENDPOINT,
  DEFAULT_TRACES_ENDPOINT,
  DEFAULT_LOGS_ENDPOINT,
  DEFAULT_EXPORT_INTERVAL_MS,
} from './settings.js';
