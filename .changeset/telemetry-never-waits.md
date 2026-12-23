---
"fyrqo": minor
---

Stop an OpenTelemetry collector that is slow, away or overloaded from slowing down requests or a stop. `telemetry()` now sends one request at a time. After one that failed it waits as long as `Retry-After` asks, or about a second, then twice as long each time, up to 30 seconds. Before, each request could start a send while the collector was away. A batch that the collector refuses for good is dropped, and the next ones are still sent.

`fyrqo_telemetry_spans_dropped_total` in the metrics counts the spans that never arrived.

Changes (Servers): a stop runs `onStop` first and then sends the telemetry that is left. It waits at most `telemetry.stopTimeout` for that, 2000 ms unless you set it. A silent collector could use up the whole `shutdown.timeout` before and leave `onStop` no time.

**What to do:** raise `stopTimeout` if your collector needs longer to take the last spans. A Rust program that drives `fyrqo_server::Server` itself has to call the new `stop_telemetry()` at its end: `idle()` no longer sends the last spans. `fyrqo_server::serve()` does it for you.
