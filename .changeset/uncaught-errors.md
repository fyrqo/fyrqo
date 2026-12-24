---
"fyrqo": patch
---

A promise that nobody awaits no longer ends the server, and `handleError` hears of it.

Changes (Servers): when a promise fails that nobody awaits (`void audit()` in an endpoint, with the audit service away), a server on Bun, Node or Deno logs the error with the id of its request, calls `handleError` once with `where: 'background'`, and goes on. The process ended at once, every request in flight was cut, and the log had neither the request nor a word of `handleError`. Bun knows the request of such a promise since 1.5; below it, and for work that no request began, the error is in the log only.

Changes (Servers): after an error that a timer or an event throws, the server finishes the requests it has, runs `onStop` and ends with exit code 1. It ended at once. With several workers the main process starts another one, as before.

**What to do:** nothing, unless your process should end at a promise that nobody awaits, as before. Then listen to `unhandledRejection` yourself, and end it there.

Changes (Servers): an app that listens to `unhandledRejection` or `uncaughtException` of the process itself, as some error trackers do, has these errors to itself and decides what becomes of the process, as before. With `server.shutdown.signals: false` both are left to your own program too.

Changes (Servers): work that `handleError` itself gives to `ctx.defer`, such as a report to an error tracker, is only logged when it fails, on both runtimes. `handleError` was called for that too, and so again and again while the tracker was away.

Changes (Servers): a call in `ctx.defer` that is made with `ctx.request.signal` and ends because the visitor has left is no error, on both runtimes, as in the handler itself. The log and `handleError` had it.
