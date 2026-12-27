---
'fyrqo': patch
---

A build for Rust says when it can't read an option of a route.

Changes (Build): a build for Rust stops at an option of a route, a channel or `src/hooks.ts` that is not a `const`, such as `export let rateLimit`, and at `before` or `after` as a function.

**What to do:** write `export const rateLimit = …` and `export const before = [auth]`.
