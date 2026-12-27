---
'fyrqo': minor
---

An app with Rust of its own has its Rust server behind a server in Duoryn. `fyrqo build --runtime duoryn` compiles the endpoints it can to Duoryn, and the Rust server has the rest: your endpoints in Rust, and TypeScript that compiles to Rust. Bun runs beside it only for code that stays JavaScript. Until now Bun had all of that and called your Rust functions one by one. An endpoint that calls a Rust function answers twice as many requests a second.

Changes (Servers): a build with `--runtime duoryn` of an app that has a crate starts with `dist/server/app` and has no `dist/index.js`.

**What to do:** start such a build with `dist/server/app`, `fyrqo start` or the `Dockerfile` that the build writes.
