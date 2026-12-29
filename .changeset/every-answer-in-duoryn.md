---
"fyrqo": minor
---

Changes (Servers): a server in Duoryn follows `etag()`, `compression()`, `profile()` and `api.version` itself, and `server.fetch` keeps no route from it. An app with one of them had all of its routes answered by the JavaScript. The options that only the JavaScript can follow still do that: `encodings`, a `dynamic` level and some patterns for `types` of the compression, and `profile({ slow })`. The program also sends the app's files with `compression()` on, and leaves the compressed copies to the JavaScript. `security`, `deprecated` and `sunset` of `route()` keep no endpoint from it either, and `rateLimit` keeps only the routes that it counts.
