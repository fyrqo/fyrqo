# RFC 0044: Runtime and loading controls

- Start date: 2026-12-22
- Status: implemented (2026-12-22)

## Motivation

A TypeScript-only service can use server libraries outside the Rust compiler subset.
Services that ship for both runtimes need early translation feedback. A route report
should explain the browser cost of a shared dependency before an app opts into preloading.

## Design

1. Require portability checks on Rust. TypeScript apps can set `portable: true` for the
   same checks. Explicit `portable: false` keeps the TypeScript-only restriction.
2. Bind local servers to loopback and accept `--host` on dev and preview. Resolve
   `server.forwardedHeaders` only for trusted proxies and accept one header family.
3. Support atomic `KvStore.increment` for shared counters. Return the new count. Expiry
   applies to a new window. Surface saved response replays with `Idempotency-Replayed`.
4. Prefetch HTML only in the client router. Stage styles on confirmed navigation and
   bound idle reads with `app.navigation.fetchTimeout`. Report static chains and request
   depths on each route. Allow `app.islands.sharedPreloadBytes` to spend a byte budget
   on shared initial modules. Leave the allowance at zero unless requested.

## Migration and verification

Enable `portable: true` to retain early checks on TypeScript. Set the proxy header family
explicitly when using RFC 7239. Keep deployment interfaces private by default. Exercise
both runtimes, missing dependencies, concurrent writes, cancelled loads, silent streams
and pages containing only deferred entries. Compare build reports with the final HTML.
