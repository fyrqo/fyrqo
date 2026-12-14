---
'fyrqo': minor
---

Job helpers in `fyrqo/test` (RFC 0024). Nothing runs a job by itself in a test: `ctx.jobs.sent()` of `createContext`
and `app.jobs.sent()` of `loadApp` list what was sent, and `runJobs(app)` (or `runJobs(ctx)`, or `runJobs()` for every
open app) does at once what a server's runner would have done by the time `clock` says: due jobs, delayed jobs and
retries once due, and the schedules' ticks since the last call. It resolves with each run's `outcome` and `error`.
`createContext({ jobs: { name: module } })` checks sends by their schemas and runs them with the context's stores. On
`loadApp(root, { runtime: 'rust' })` the same tests run against the Rust server, built with test hooks (the new
`test` feature of `fyrqo-server`, which `fyrqo build` never turns on), and `clock` moves the server's time too.

`createContext()`'s `ctx.sent` (new in this release) is `await ctx.jobs.sent()`.
