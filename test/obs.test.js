import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import * as obs from '../src/obs/index.js';

let server;
let base;
const received = { metrics: [], traces: [], logs: [] };

before(async () => {
  server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('latin1'); // protobuf keeps strings verbatim
      const key = req.url.split('/')[1];
      received[key]?.push({ type: req.headers['content-type'], body });
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

test('settings default to the workspace backends', () => {
  const s = obs.resolveSettings({});
  assert.equal(s.metricsEndpoint, 'https://victoriametrics.local:8428/opentelemetry/v1/metrics');
  assert.equal(s.tracesEndpoint, 'https://tempo.local:4318/v1/traces');
  assert.equal(s.logsEndpoint, 'https://loki.local:3100/loki/api/v1/push');
  assert.equal(s.exportIntervalMs, 15000);
  assert.equal(s.service, 'unknown');
  assert.equal(s.version, 'dev');
});

test('settings: service from resource attributes, empty endpoint disables, SDK switch disables all', () => {
  const s = obs.resolveSettings({
    OTEL_RESOURCE_ATTRIBUTES: 'service=common-service,process=web',
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: '',
    OTEL_METRIC_EXPORT_INTERVAL: '5000',
  });
  assert.equal(s.service, 'common-service');
  assert.deepEqual(s.attributes, { service: 'common-service', process: 'web' });
  assert.equal(s.tracesEndpoint, '');
  assert.equal(s.exportIntervalMs, 5000);
  const off = obs.resolveSettings({ OTEL_SDK_DISABLED: 'true' });
  assert.deepEqual([off.metricsEndpoint, off.tracesEndpoint, off.logsEndpoint], ['', '', '']);
});

test('calls before start are no-ops', async () => {
  const lines = [];
  obs.setOutput((l) => lines.push(l));
  obs.recordHTTP('GET', '/', 200, 0.01);
  assert.equal(await obs.span('noop', async () => 42), 42);
  obs.log.info('hello');
  assert.equal(JSON.parse(lines[0]).msg, 'hello');
});

test('Node process warnings printed via console.error are logged as WARN', async () => {
  const lines = [];
  obs.setOutput((l) => lines.push(l));
  obs.start({ OTEL_SDK_DISABLED: 'true' });
  console.error('(node:1) [DEP0169] DeprecationWarning: `url.parse()` behavior is not standardized');
  console.error('real failure');
  await obs.shutdown();
  assert.deepEqual(lines.map((l) => JSON.parse(l).level), ['WARN', 'ERROR']);
});

test('recordTask rejects an unknown status', () => {
  assert.throws(() => obs.recordTask('fetch', 'ok', 1), /status must be one of/);
});

test('start sends metrics, traces and logs to the configured endpoints', async () => {
  const lines = [];
  obs.setOutput((l) => lines.push(l));
  obs.start({
    OTEL_RESOURCE_ATTRIBUTES: 'service=demo',
    OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: `${base}/metrics`,
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `${base}/traces`,
    LOKI_PUSH_URL: `${base}/logs`,
    BUILD_VERSION: 'v1.2.3',
    BUILD_COMMIT: 'abc123',
  });

  obs.recordHTTP('get', '/users/:id', 200, 0.012);
  obs.registerTask('fetch', 300);
  obs.recordTask('fetch', 'success', 1.5);
  obs.meter().createCounter('orders_created_total').add(2);
  let traceId = '';
  await obs.span('user.load', async () => {
    await new Promise((r) => setTimeout(r, 5));
    traceId = obs.currentTraceId();
    obs.log.info('user loaded', { user_id: 7 });
    console.warn('cache miss %s', 'users', { key: 7 });
  });
  await assert.rejects(obs.span('user.fail', async () => { throw new Error('boom'); }), /boom/);
  obs.log.debug('dropped below INFO');
  const patched = console.warn;
  await obs.shutdown();
  assert.notEqual(console.warn, patched, 'console restored after shutdown');

  assert.match(traceId, /^[0-9a-f]{32}$/);
  assert.equal(lines.length, 2);
  assert.equal(JSON.parse(lines[0]).trace_id, traceId);
  assert.deepEqual(
    (({ level, msg, key, trace_id }) => ({ level, msg, key, trace_id }))(JSON.parse(lines[1])),
    { level: 'WARN', msg: 'cache miss users', key: 7, trace_id: traceId },
  );

  const metrics = received.metrics.map((r) => r.body).join('\n');
  for (const name of [
    'service_build_info', 'service_start_time_seconds', 'http_server_requests_total',
    'http_server_request_duration_seconds', 'task_runs_total', 'task_run_duration_seconds',
    'task_last_success_timestamp_seconds', 'task_interval_seconds', 'orders_created_total',
  ]) assert.ok(metrics.includes(name), `metric ${name} missing`);
  assert.ok(received.metrics.every((r) => r.type === 'application/x-protobuf'), 'VictoriaMetrics only accepts protobuf');
  for (const v of ['demo', 'v1.2.3', 'abc123', '/users/:id']) assert.ok(metrics.includes(v), `label value ${v} missing`);

  const traces = received.traces.map((r) => r.body).join('\n');
  assert.ok(traces.includes('user.load') && traces.includes('user.fail'));
  assert.ok(traces.includes('service.name'));

  const push = JSON.parse(received.logs[0].body);
  assert.deepEqual(push.streams[0].stream, { service: 'demo' });
  const [ts, line] = push.streams[0].values[0];
  assert.match(ts, /^\d{19}$/);
  assert.equal(JSON.parse(line).msg, 'user loaded');
  assert.equal(JSON.parse(push.streams[0].values[1][1]).msg, 'cache miss users');
});
