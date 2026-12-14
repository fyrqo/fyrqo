---
'fyrqo': minor
---

The production server uses every core and leaves part of the CPU free (RFC 0026). `server.workers` (`'auto'`: every
core the process may use) runs that many worker threads on Rust and processes sharing the port on TypeScript (Bun
on Linux, Node, Deno on Linux), supervised: one that dies is started again, and a signal stops them all.
`server.reserve` (0.1) keeps that share of the CPU free: above it, new requests wait in a queue of `server.queue`
(1024), and a full queue answers `503` with `Retry-After: 1`, counted in the metrics; health and readiness answer at
once. `--workers` and `FYRQO_WORKERS` set the count at deploy time. A TypeScript app that keeps state in one
process's memory (the ISR cache, memory KV, rate limits, realtime channels) is told so when more than one worker
starts. Upgrading: a TypeScript server now starts one process per core; set `server.workers: 1` for the old behaviour.
The Rust profile endpoint reads its files off the worker threads.
