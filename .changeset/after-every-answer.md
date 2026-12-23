---
"fyrqo": patch
---

Changes (Requests): the `after` hooks that a page or an endpoint exports run on two more answers: the `400` for a search that does not match its `search` schema (with `app.invalidSearch: '400'`), and a page's `405` for a method it has no action for. The `after` hooks of its layouts and of `src/hooks.ts` had both already, and on the Rust server all of them did.
