---
"fyrqo": patch
---

Changes (Build): `fyrqo build` warns when a route behind a `guard` gets a `cache` that a CDN may keep from outside the guard, such as `rules: { '/**': { cache: 'public, max-age=60' } }` in the config or a layout further out. The CDN would give the answer to everybody, without asking the guard. So it does for a `Cache-Control` in the `headers` of the config. The headers are as they were.

**What to do:** write `export const cache = 'private, no-cache'` beside the guard, or the `cache` you want when the answer is for everybody. Where the config's `headers` say it, write a `Cache-Control` for the guarded paths there, after the one for all.
