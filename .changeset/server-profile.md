---
'fyrqo': minor
---

`server.profile` reads the server's memory while it runs, opt-in like `metrics` and `telemetry`, on the TS server
(Bun, Node, Deno), the Rust binary and `fyrqo dev`. `GET /_fyrqo/profile` answers the process's memory; `?heap`
downloads a heap profile: a V8 heap snapshot on Bun and Node (Chrome DevTools opens it), and on Rust, with
`profile: { heap: true }`, dhat's profile of every allocation by where it was made, from a binary built with the
profiler only then. Heap profiles hold the heap's contents, so outside `fyrqo dev` they need `FYRQO_PROFILE_TOKEN`,
and with it set the endpoint wants that bearer token.
