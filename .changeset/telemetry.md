---
'fyrqo': minor
---

`server.telemetry` records a server span per request (continuing a W3C `traceparent` or starting a trace, sampled at `telemetry.sample`) and sends the spans and the metrics to an OpenTelemetry collector as OTLP/HTTP JSON, with no SDK to install. `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_SERVICE_NAME` and `OTEL_EXPORTER_OTLP_HEADERS` win over the config. Access logs gain `traceId` and `spanId`, audit events `traceId`, and `platform.trace.traceparent` carries the trace to the app's own calls. The queue is bounded and flushed on shutdown. Both runtimes; the Rust binary sends to a collector over plain HTTP.
