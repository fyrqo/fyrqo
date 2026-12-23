---
'fyrqo': patch
---

Changes (API): on the TypeScript runtime, an endpoint answers `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`, and `HEAD` through `GET`, when it exports a handler for them. Every other method gets the 405, on every host, as on the Rust runtime.

**What to do:** answer another method, such as `PROPFIND`, in `handle` of `src/hooks.ts`.
