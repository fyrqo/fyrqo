---
"fyrqo": patch
---

Let requests, streams and WebSockets in flight finish when a stop signal comes more than once. With several workers,
a service manager that signals every process (systemd does by default) no longer ends them in the middle of an answer.
At a terminal, a second Ctrl+C still ends the server at once, now with every worker, and on the Rust server too. The
exit code is then 130.

`fyrqo start` waits for its servers however often it is signalled. When a Rust server fails, `fyrqo start` now exits
with that server's exit code instead of 0: check scripts that relied on 0.
