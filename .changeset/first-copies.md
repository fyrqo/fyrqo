---
"fyrqo": patch
---

A large script no longer holds up a TypeScript server that has just started.

Changes (Servers): the TypeScript servers compress a file's first copy beside the requests, as the Rust server does. On Node one large script held up every request meanwhile. Whoever asks for a file first waits one second at most for its best copy, and then gets it at the `dynamic` quality. A server that is told to stop does not finish such a copy first.
