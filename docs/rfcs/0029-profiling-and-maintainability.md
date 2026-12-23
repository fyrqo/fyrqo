# RFC 0029: Profiling in development, trends in the preflight, and ratchets for a large codebase

- Start date: 2026-12-14
- Author(s): axxra
- Status: implemented (2026-12-22; accepted by the maintainer on 2026-12-22)
- Tracking issue:

## Summary

Three additions, so a slowdown, a leak, a flaky test or a growing file is seen the day it appears, not when a
user reports it:

1. **Profiling for apps, on both runtimes:**
   - every response in `fyrqo dev` carries a `Server-Timing` header with its phases (hooks, guards, loaders, render,
     handler, deferred work), shown in the browser's network panel;
   - `server.profile` gains CPU profiles (`?cpu=5` samples five seconds) next to memory readings and heap
     snapshots. Opt-in in production, as the memory profiles are.
2. **Trends in the preflight:** each unit's duration and peak memory are recorded per run in
   `.preflight/history.jsonl`. A unit much slower or heavier than its recent runs is reported, and so is one that
   failed and then passed on the same inputs (flaky). `--bench` runs the benchmarks against `main` locally, as CI
   does.
3. **Ratchets for maintainability:** file length, function length and duplicated code are counted from the syntax
   tree, like the type-escape ratchet: a count that rises fails, one that falls must be lowered.

## Motivation

The preflight already proves a change correct (tests, coverage, types, sizes, parity). It doesn't show when a
change makes something slower, heavier or less reliable without breaking it, and an app developer has no breakdown
of where a slow request spends its time. In a codebase this size, files that only grow (`server/handler.ts` is
1,597 lines) and logic copied between the TS and Rust sides cost more debugging time than any single bug.

## Detailed design

### 1. Profiling

- **`Server-Timing`** (W3C): in `fyrqo dev` always, in production when `server.profile` is on and the request
  carries the token. Entries: `hooks`, `guard`, `load;desc="/blog/[slug]"`, `render`, `handler`, `total`, each
  with its duration. Both runtimes emit the same names; parity tests compare the names, not the times.
- **CPU profiles:** `GET /_fyrqo/profile?cpu=<seconds>` returns a `.cpuprofile` (Chrome DevTools format) from
  Bun's and Node's inspector, Deno's where it has one, and on Rust a pprof profile (the `cpu-profile` feature,
  like `memory-profile`). Never on by default; the token rules of `server.profile` apply.
- **Slow requests are logged** with their phases when they pass `server.profile.slow` milliseconds.
- **The route travels with the response.** The handler knows the matched route; the server in front records the
  metrics and spans. A server asks for what it needs per request (`platform.observe` in TS, `Platform::observe` in
  Rust: the route, the phases), and the app answers in two headers between Fyrqo's own parts, `x-fyrqo-route` (the
  pattern, `/blog/[slug]`) and `x-fyrqo-timing` (the phases as `Server-Timing` entries), which the server removes
  before the response leaves. The server adds `total`. Metrics gain a `route` label, spans `http.route` and the
  name `{method} {route}`, access logs a `route` field. In `fyrqo dev` no server stands in between, so the handler
  writes `Server-Timing` itself.

### 2. Trends

- `.preflight/history.jsonl` gets one line per unit per run: hash, result, seconds, peak memory (the cgroup's
  `memory.peak` from `PREFLIGHT_WRAP`, or the process's max RSS).
- After a run, the preflight compares each unit with the median of its last runs on the same machine: over 1.5×
  the time or memory is reported as a warning (not a failure; machines vary), with the numbers.
- **Flaky:** a unit whose inputs (hash) did not change but whose result did is reported by name, every run, until
  it is fixed.
- `bun run preflight --bench` runs `scripts/bench-compare.ts` (both suites) against `main`, with CI's thresholds.

### 3. Ratchets

- `scripts/maintainability.test.ts` counts, over `packages/fyrqo/src`, `scripts` and `crates/*/src`:
  - files over 800 lines;
  - functions over 120 lines;
  - duplicated blocks (the same 12 or more normalized lines in two places).
- The counts are recorded in the test, like `scripts/types.test.ts`: a rise fails, a fall must be lowered there.
- Splitting today's largest files (`server/handler.ts`, `cli/schema.ts`, `cli/build.ts`, `compiler/i18n.ts`) is
  done step by step, each a refactor with no behaviour change.

## Cost

Profiling code runs only when asked for (dev, a token, or `slow`), so production pays nothing by default: with
neither, no clock is read per phase. The preflight
gains a few milliseconds per unit. The ratchets run with the unit tests.

## Implementation plan

1. Preflight history, regressions and flaky detection; `--bench`.
2. The maintainability ratchets with today's counts.
3. `Server-Timing` on both runtimes, with parity of the names. **Done** (branch `feat/observability`): phases in
   `config/timing.ts` / `crates/fyrqo/src/timing.rs`, names in `SERVER_TIMING_PHASES`; parity by the shared cases of
   `crates/fyrqo/tests/fixtures/server-timing.json` (both runtimes' unit tests), by `scripts/rust-parity.ts` on
   examples/basic, and by the server conformance suite. With it, the route on metrics, spans and access logs.
4. CPU profiles (Bun, Node, Deno; Rust behind `cpu-profile`) and slow-request logs. Slow-request logs **done**
   (`server.profile.slow`, both servers). CPU profiles **done** (branch `feat/cpu-profile`): `?cpu=<seconds>` (5 by
   default, at most `PROFILE_CPU_MAX_SECONDS`, 60) gives a `.cpuprofile` from `node:inspector` on Bun and Node, and on
   Deno where its `node:inspector` has a session (501 with Deno's reason where not); on Rust, with
   `profile: { cpu: true }`, `fyrqo build` turns on the `cpu-profile` feature and the binary answers a gzipped pprof
   profile from the [`pprof`](https://crates.io/crates/pprof) crate (TiKV's, maintained, Linux and macOS, protobuf from
   pre-generated code so no `protoc`), 501 without it. The token rules of heap snapshots apply (404), one profile runs at
   a time per process (409), and Bun's idle timeout is lifted for the request. The gating cases are the same in
   `packages/fyrqo/test/serve/cpu-profile.test.ts` and `crates/fyrqo-server/tests/ops.rs`.
5. Splitting the largest files, one at a time. Started: `renderTree` in `server/handler.ts` and `render_tree` in
   `app.rs` split from the documents they render.
