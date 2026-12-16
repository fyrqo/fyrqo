---
'fyrqo': minor
---

Nine bounds and intervals that were fixed are now options, with the same defaults, on both runtimes: `server.telemetry.batch` (512) and `server.telemetry.queue` (2048), `security.reportMaxEntries` (1000), `app.deferMaxTasks` (1024), `server.reserveInterval` (1000 ms), `server.retryAfter` (1 s), `server.profile.cpuMaxSeconds` (60), `server.restartDelay` (1000 ms, TypeScript workers) and `server.tls.altSvcMaxAge` (86 400 s, Rust's HTTP/3). A value that is not a whole number from its least value is a config error naming the option.
