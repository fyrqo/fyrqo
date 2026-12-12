---
'fyrqo': patch
---

TypeScript compiled to Rust gives the answer TypeScript gives, or the build stops at the expression and says what to write instead (finding 65 of the GPT audit of 2026-12-12). Each case built and answered HTTP 200 on both servers, with a different body from the native binary.

- **Optional chains over method calls.** A `?.` that found `null` or `undefined` only skipped the next step, so the methods after it ran on the missing value. **Before:** with no `?city=`, `city?.trim().toLowerCase() ?? 'all'` gave `"undefined"` in Rust (`"all"` in TypeScript) and `city?.split(',') ?? ['all']` gave `["undefined"]`, which could narrow a report to a city called "undefined". **Now:** a `?.` that finds a nullish value ends the whole chain with `undefined`, the arguments of later calls included, as ECMAScript does; members, computed members (`a?.[i]`), methods and array callbacks alike, nested chains each on their own. `?.()` stops the build: every function portable code can call exists. With them, `ctx.url.searchParams.get(name)` and `ctx.request.headers.get(name)` are `null` for a missing name in Rust too (they were `undefined`, so `=== null` was false and JSON left the key out), and a ctx field read further (`ctx.locals.user.name`, `ctx.params.id.length`) reads that property: it gave the whole `user`, and the id itself.

The client bundles do not change.
