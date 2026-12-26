---
"fyrqo": patch
---

An island whose `computed()` reads a `let` that changes after it shows the same value with the Rust server as with Bun: `let a = 1; const twice = computed(() => a * 2); a = 2` is 4. The Rust server rendered the value from before the change.

Changes (Rust): the browser alone renders an island with such a `computed()`, and the build names it.

**What to do:** nothing in most apps. To have it in the HTML of the server, put the `computed()` after the last change.
