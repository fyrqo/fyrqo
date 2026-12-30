---
"fyrqo": patch
---

Changes (Rust): code that becomes Rust uses query parameters as on the JavaScript servers: `ctx.url.searchParams.has('q')`, `getAll()`, `size`, `toString()`, `forEach()`, `for (const [name, value] of ctx.url.searchParams)`, `Object.fromEntries(ctx.url.searchParams)`, `const { searchParams } = new URL(ctx.request.url)`, `new URLSearchParams({ q })` with `set()`, `append()` and `delete()`, and functions with a parameter `(params: URLSearchParams)`. Only `searchParams.get(name)` had a form before, and all of the others stopped the build.
