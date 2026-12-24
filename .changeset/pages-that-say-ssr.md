---
"fyrqo": patch
---

The build and `fyrqo check` also warn about a page with `export const ssr = true` when all of its loader's data is in the HTML because the component it exports is an island of another file. Any `ssr` kept them silent; now only `ssr = false` does, which asks for that.
