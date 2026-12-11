---
'fyrqo': patch
---

Compiler, router and build fixes from the audit:

- The Rust build runs a `catch` handler before the `finally` block, as JavaScript does.
- A `switch` statement compiles again (it failed every build), tries each case before a `default`, and honours fall-through and `break`.
- The Rust build passes on the optional arguments of built-ins (`parseInt(s, radix)`, `split(sep, limit)`, `includes`/`indexOf`/`startsWith`/`endsWith` positions, `concat(a, b)`), and an argument it can't pass on is a compile error instead of being dropped.
- An index route (`/catalog`) wins over a sibling optional or rest route (`/catalog/[...path]`) that would match nothing, on both runtimes.
- `href()` encodes a slash in a single `[param]` as `%2F`, so the link matches back to the same value; `[...rest]` params keep their slashes.
- `href()` inlining leaves calls to a local function that shadows the imported `href`.
- Two routes that would write the same file (`/` and `/index`, a `/404` route and the generated `404.html`, a route and a file in `public/`) stop the static or hybrid build with both names.
- The Rust build prerenders dynamic pages from their `entries()`, like the TS build.
- Domain-based locales get their generated `sitemap.xml`.
- A schema `pattern` the Rust runtime can't compile (lookaround, backreferences, `\p{…}`) stops the build of a portable app; the openapi guide lists the portable syntax.
