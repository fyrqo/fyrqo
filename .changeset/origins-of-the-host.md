---
"fyrqo": minor
---

`cors({ origins, originsEnv: 'APP_ORIGINS' })`: the host names the origins. Where the variable is set, its origins take the place of those in the config, so one build serves a trial address and the live one. It holds for answers, preflights, forms and channels, on the JavaScript, Rust and Duoryn servers, and in `rules.cors` of a path or a route.

A `cache` rule that keeps answers out of caches (`cache: false`, `'no-store'`, `'private'`) now holds for errors as well. What a handler, a guard or a hook threw had no `Cache-Control` (a 401, 403 or 429), or only `private`.

Changes (Requests): With `cache: false` in the rules of a path or a route, an error there is sent with `Cache-Control: no-store`, and with `cache: 'private'` as `private`. Before, only what the handler returned had it.
