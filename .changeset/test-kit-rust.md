---
'fyrqo': minor
---

`fyrqo/test` (RFC 0024): `loadApp(root, { runtime: 'rust' })` builds the app for the Rust runtime, starts the binary on a free port, and lets the same `testClient` tests run against it, so an app checks both runtimes with one suite. `testClient(app).as(values)` gives a client signed in with a real session cookie (both runtimes open it). `mockFetch` matches path parameters (`{id}`, `[id]`, `[...rest]`) and types the answers of the app's own operations. `loadApp` serves public files, takes `dev: false` for a production build, and `close()` (or `await using`) removes its build. Importing `fyrqo/test` from the app's own modules now fails the server build too, not only the browser build.
