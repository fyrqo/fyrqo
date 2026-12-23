---
"fyrqo": patch
---

A promise that nobody awaits no longer ends the server, and `handleError` hears of it.

Changes (Servers): when a promise fails that nobody awaits (`void audit()` in an endpoint, with the audit service away), a server on Bun, Node or Deno logs the error with the id of its request, calls `handleError` once with `where: 'background'`, and goes on. The process ended at once, every request in flight was cut, and the log had neither the request nor a word of `handleError`. Bun knows the request of such a promise since 1.5; below it, and for work that no request began, the error is in the log only.

Changes (Servers): after an error that a timer or an event throws, the server finishes the requests it has, runs `onStop` and ends with exit code 1. It ended at once. With several workers the main process starts another one, as before.

Changes (Servers): with `server.shutdown.signals: false` both are left to your own program, as before.
