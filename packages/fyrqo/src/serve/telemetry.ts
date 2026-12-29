/** `server.telemetry` as a process runs it: the exporter, made from the options and OpenTelemetry's environment variables. */
import {
  OTEL_ENDPOINT_ENV,
  OTEL_HEADERS_ENV,
  OTEL_RESOURCE_ATTRIBUTES_ENV,
  OTEL_SERVICE_NAME_ENV,
  OTLP_BATCH,
  OTLP_ENDPOINT,
  OTLP_INTERVAL,
  OTLP_QUEUE,
  TELEMETRY_SERVICE_NAME,
} from '#config/defaults'
import { Exporter, type ExporterOptions, otelPairs, resourceOf } from './otlp.ts'

/** The options of `telemetry()`, where it is on. */
export interface Telemetry {
  endpoint?: string
  serviceName?: string
  headers?: Record<string, string>
  interval?: number
  batch?: number
  queue?: number
  stopTimeout?: number
  sample?: number
}

/** Sends the spans and metrics of one process. `setting` reads a variable of the environment. `worker`: its number among several. */
export function exporterOf(
  telemetry: Telemetry,
  setting: (name: string) => string | undefined,
  { fetch, metrics }: Pick<ExporterOptions, 'fetch' | 'metrics'>,
  worker?: number,
): Exporter {
  const given = otelPairs(setting(OTEL_RESOURCE_ATTRIBUTES_ENV))
  const service =
    setting(OTEL_SERVICE_NAME_ENV) ||
    given['service.name'] ||
    (telemetry.serviceName ?? TELEMETRY_SERVICE_NAME)
  return new Exporter({
    endpoint: setting(OTEL_ENDPOINT_ENV) ?? telemetry.endpoint ?? OTLP_ENDPOINT,
    resource: resourceOf(service, given, worker),
    headers: { ...telemetry.headers, ...otelPairs(setting(OTEL_HEADERS_ENV)) },
    fetch,
    interval: telemetry.interval ?? OTLP_INTERVAL,
    batch: Math.max(1, telemetry.batch ?? OTLP_BATCH),
    queue: Math.max(1, telemetry.queue ?? OTLP_QUEUE),
    metrics,
  })
}
