# RFC 0017: Performance and memory contract

- Start date: 2026-12-11
- Author(s): axxra
- Status: accepted (the maintainer approved the plan that includes it, 2026-12-11)
- Tracking issue:

## Summary

Fyrqo's promise is small, fast and frugal. Today two parts of it are enforced in CI: the client size budgets and
Lighthouse. This RFC adds what's missing, so no change can quietly make Fyrqo heavier, slower or leakier:
- a reactivity benchmark;
- memory-leak tests;
- a bound on every cache;
- regression checks for server throughput and memory in both runtimes;
- design rules every feature must meet, including RFCs 0014–0016.

## Motivation

| Area | Enforced today | Gap |
| --- | --- | --- |
| Client JS size | Brotli budgets per bundle (`bun run size`) | No check that unused features cost 0 bytes in an app |
| Page speed | Lighthouse CI on `examples/basic` | Interactions (INP) aren't measured after start |
| Reactivity speed | Nothing | A slower signal graph would go unnoticed |
| Memory | Nothing automated | Leaks (listeners, effects, caches, timers) would only show in production |
| Server throughput and memory | `scripts/bench.ts`, by hand | No regression check for TS or Rust |
| Caches | Each bounded by its own choice (ISR hosts, realtime queues, prefetch) | No rule, so the next cache may not be |

The upcoming state and data features (resources with a shared cache, history, reactive proxies) are exactly where
memory and speed regressions come from. The contract has to exist before they land.

## Detailed design

### 1. Rules every feature follows

These rules are checked in review against the RFC template's Cost section, and by the tests below where they can
be.

- **Pay only for use.** A feature an app doesn't import adds 0 bytes to its client JS and no work at run time.
  Development-only code (warnings, the devtools registry) sits behind `import.meta.env.DEV` and is removed from
  production builds.
- **Lazy by default.** Create on first use:
  - `reactive()` makes a property's signal when it's first read;
  - a resource fetches when it's first used;
  - islands load as their strategy says.
- **Every cache and buffer has a bound,** with the default in `defaults.ts`:
  - the resource cache: `gcTime`, which frees unused entries (default 5 min), and `maxEntries`;
  - store history: `limit`;
  - prefetched pages: TTL and eviction;
  - the ISR caches: size and hosts;
  - realtime queues: bytes;
  - before-paint scripts: bytes;
  - island props: a development warning.

  A test lists every module-level `Map`/`Set`/array that can grow and fails if one has no bound or isn't a
  `WeakMap`/`WeakRef`.
- **Everything started is stopped.** Listeners, timers, observers, `AbortController`s, `BroadcastChannel`s and
  effects are released when their owner is disposed: an island removed, a keyed store disposed, a page left.
- **No work per frame and no polling** unless the app asks for it (`refetchOn.interval`). Listeners are passive
  where possible.
- **Data, not DOM.** Equality and `reconcile` (RFC 0016) decide what changed before the DOM is touched. DOM
  writes are batched, and layout is never read between writes in the runtime.
- **Server:**
  - Rendering streams.
  - No per-request work for features the app doesn't use.
  - Prebuilt strings (head scripts, manifests) are built once at start, not per request.
  - Per-request memory is released when the response ends, including on client abort.

### 2. Checks in CI

1. **"Unused costs nothing" size test.** A minimal app imports only `signal` and one island. Its client JS must
   contain none of `fyrqo/store`'s, the router's, i18n's or the image module's code. One test per optional
   feature, alongside the existing per-bundle budgets.
2. **Reactivity benchmark.**
   - **What runs:** a subset of the js-reactivity-benchmark cases (creation, propagation through wide and deep
     graphs, diamond, unstable dependencies, many effects) plus keyed `For` updates of 1k and 10k rows. It runs in
     happy-dom and in Chromium.
   - **Regression check:** each run compares against `main` on the same runner, as a ratio, so machines don't
     matter. Slower than 15% fails, and slower than 5% is reported on the PR.
3. **Memory and leak tests** (`bun test` with `Bun.gc(true)`, and Chromium with `performance.measureUserAgentSpecificMemory`
   where available).
   - **Create and dispose 10k times, then check the heap:**
     - effects, computeds and stores (keyed instances);
     - resources with in-flight requests;
     - islands mounted and removed;
     - router navigations;
     - realtime subscriptions.

     After a forced GC, the heap must be back within a set tolerance of the start, and `WeakRef`s to disposed
     owners must be cleared.
   - **Server soak:** 20k requests on `examples/basic` with streaming, ISR and an aborted request every 50. The
     heap must stay flat (within tolerance after warm-up) on Bun and Node. Peak RSS for the Rust binary is
     checked the same way.
4. **Server throughput and memory.** `scripts/bench.ts` runs in CI for TS and Rust. Requests per second, p99
   latency, peak memory and start-up time are compared with `main` as ratios. Worse than 10% fails; anything else
   goes in the job summary.
5. **Interaction speed.** A Chromium test measures INP-style timings, for:
   - toggling 1k keyed rows;
   - typing in an island input;
   - a client navigation with a morph.

   Budgets are in milliseconds, under CPU throttling.
6. **Lighthouse** stays: 100s on `examples/basic`.

### 3. Published numbers

`benchmarks/README.md` lists only numbers produced by these scripts, written by the CI job, not copied by hand.
The current file is out of date: it names the old `@fyrqo/core` packages, quotes ~2.4 KB where the runtime is now
3.59 KB, and points to a `lighthouse.yml` that doesn't exist.

### 4. Applied to the pending RFCs

| RFC | What the contract requires |
| --- | --- |
| 0014 before-paint | Scripts capped in bytes; generated once at build; nothing at run time |
| 0015 server-only code | Build-time only: 0 bytes, 0 run-time work |
| 0016 state | `equals` the only core addition (the runtime budget is re-measured). Everything else in `fyrqo/store`, tree-shaken per export. Resource cache: `gcTime` and `maxEntries`. History: `limit`. `reactive()` signals made on first read and released with the object (a `WeakMap`). Each feature adds its row to the leak test and the benchmark |

## Cost

CI time: about 3–5 minutes more, in parallel jobs. No cost to apps.

## Alternatives

- **Rely on review alone:** regressions in speed and memory are invisible in a diff.
- **Absolute thresholds:** runner speed varies. Ratios against `main` on the same runner are stable.

## Adoption

Nothing changes for apps. Contributors get failing checks with the numbers when a change costs too much.

## Implementation plan

1. Bounds audit: list every growable structure in the runtime and server, and add missing bounds (with defaults
   in `defaults.ts`) and the test that enforces them.
2. The "unused costs nothing" size tests.
3. The leak tests (client and server soak).
4. The reactivity and interaction benchmarks with comparison against `main`.
5. `bench.ts` in CI with ratios.
6. `benchmarks/README.md` written by CI.

## Decided

- **Thresholds** start at 15% (reactivity) and 10% (server), and are tuned after a week of runs on GitHub runners.
