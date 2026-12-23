---
"fyrqo": minor
---

Changes (Servers): an `init` in `src/hooks.ts` that fails is tried again until it works. Before, a server whose `init` threw once
(the database was a moment late) answered 503 until somebody restarted it, and with several workers a part of the
visitors got that 503 while the others were served.

- The TypeScript and the Rust server try again after 1 second (`server.restartDelay`), then 2, 4 and so on, up to 30.
  Readiness (`/_fyrqo/ready`) says 503 `failed` meanwhile, and the log names the error once for each try. Background
  jobs start when `init` has worked.
- On hosts that start per request (Workers, functions), the next request runs `init` or `onStart` again. A failure
  answers 503 with `Retry-After: 5` there too, and is logged.

**What to do:** write `init` so that it can run twice in one process. Close what it opened before it throws. To end the
process instead, so that a service manager starts a new one, call `process.exit(1)` in `init`.
