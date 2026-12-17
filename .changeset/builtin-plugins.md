---
'fyrqo': minor
'create-fyrqo': patch
---

Fyrqo's built-in HTTP features are plugins now (RFC 0031 §1), from the new `fyrqo/plugins`: `cors()`, `rateLimit()`,
`cache()` (the response cache's store and CDN purge by tag), `compression()`, `etag()` and `securityHeaders()`
(everything `security` holds, `preset: 'strict'`, CSP nonces, SRI, Trusted Types and change reports included). Each
takes the options of the config key it replaces and answers as it did, at the same place in the request, on both
runtimes. Nothing is on unless listed. A build that doesn't list one has none of its code: the server entry passes
the handler only the built-ins in use, and the Rust binary is built with only their Cargo features (`cors`,
`rate-limit`, `cache`, `etag`, `security-headers` of the `fyrqo` crate, `compression` of `fyrqo-server`). An app's
plain server bundle is about 13 kB smaller (minified).

The old keys (`backend.cors`, `app.rateLimit`, `app.cache`, `app.cdn`, `server.compression`, `app.etag`, `security`)
keep working until 1.0. Each warns once per start with the line to write, and `fyrqo doctor` lists them. With both,
the plugin wins. `definePlugin()` refuses the built-ins' names. An app's own Rust crate should depend on `fyrqo` with
`default-features = false` (new crates do), so that the build decides which built-ins are in the binary. The starter
lists `securityHeaders({ preset: 'strict' })` in place of `security`.
