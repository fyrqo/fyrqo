---
"fyrqo": patch
---

A scrape of the metrics has the counts of all workers.

Changes (Servers): with several TypeScript workers, the default on a machine with more than one core, `/_fyrqo/metrics` showed the counts of the one worker that a scrape happened to reach. The counters went up and down from one scrape to the next, and Prometheus counted requests that nobody had made. The main process now adds up what all workers have counted. What a worker had counted before it ended stays in the sum.

Changes (Servers): the metrics and spans that a server sends to an OpenTelemetry collector carry a `service.instance.id`, on both runtimes a new random one for each process. Without it the metrics of several workers, or of several replicas, replaced each other in the collector. The server also reads `OTEL_RESOURCE_ATTRIBUTES`, for example to name the environment.

**What to do:** if you send metrics to a collector, add up the series of one service in your queries: each process has its own now.
