---
"fyrqo": minor
---

Changes (Build): `fyrqo dev` runs your app on the runtime that it is built for, from `backend.runtime` or `fyrqo dev --runtime duoryn` and `--runtime rust`. After a save the JavaScript answers at once, and the compiled server from when it is ready until the next save. The header `x-fyrqo-runtime` says who has answered. An app whose config says `runtime: 'rust'` now compiles the Rust server during development too: `fyrqo dev --runtime ts` stays with Bun alone.
