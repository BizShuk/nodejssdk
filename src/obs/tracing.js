// Traces over OTLP to Tempo. Span context follows async calls via AsyncLocalStorage.

import { context, isSpanContextValid, trace, SpanStatusCode } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';

const TRACER_NAME = '@bizshuk/nodejssdk/obs';

let provider = null;
let contextManager = null;

export function startTracing(settings) {
  if (provider || !settings.tracesEndpoint) return;
  contextManager = new AsyncLocalStorageContextManager().enable();
  context.setGlobalContextManager(contextManager);
  provider = new TracerProvider({
    resource: resourceFromAttributes({
      'service.name': settings.service,
      service: settings.service,
      ...settings.attributes,
    }),
    spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: settings.tracesEndpoint }) })],
  });
}

export async function stopTracing() {
  const p = provider;
  provider = null;
  if (p) await p.shutdown();
  if (contextManager) {
    context.disable();
    contextManager = null;
  }
}

// Tracer for manual spans; a noop tracer until start() enables tracing.
export function tracer(name = TRACER_NAME) {
  return provider ? provider.getTracer(name) : trace.getTracer(name);
}

function fail(s, err) {
  s.recordException(err);
  s.setStatus({ code: SpanStatusCode.ERROR, message: err?.message });
}

// Runs fn(span) inside a new active span and ends it when fn returns or its promise settles.
// Errors are recorded on the span and rethrown.
export function span(name, fn, attributes = {}) {
  return tracer().startActiveSpan(name, { attributes }, (s) => {
    let out;
    try {
      out = fn(s);
    } catch (err) {
      fail(s, err);
      s.end();
      throw err;
    }
    if (out && typeof out.then === 'function') {
      return out.then(
        (v) => {
          s.end();
          return v;
        },
        (err) => {
          fail(s, err);
          s.end();
          throw err;
        },
      );
    }
    s.end();
    return out;
  });
}

// Trace id of the active span, or '' outside a span.
export function currentTraceId() {
  const sc = trace.getActiveSpan()?.spanContext();
  return sc && isSpanContextValid(sc) ? sc.traceId : '';
}
