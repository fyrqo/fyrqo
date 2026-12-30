---
"fyrqo": patch
---

`ctx.audit()` runs in the program of a server in Duoryn, where it kept its route in JavaScript before. The line in the log is the same. With `audit` in `src/hooks.ts`, or with `telemetry()`, the JavaScript still answers such routes.
