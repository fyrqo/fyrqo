---
"fyrqo": patch
---

Changes (Requests): the Rust server reads every line of a header that comes several times, as the TypeScript servers do. Browsers send several `Cookie` lines over HTTP/2 and HTTP/3, and a cookie on a later line was not there for a loader. The same goes for `ctx.request.headers.get(name)`, which gives all values, joined with `, `. A cookie with a letter such as `é` beside the locale's or a preference's no longer hides those two.

Changes (Requests): an answer that already varies on something (`Vary: Cookie`) keeps that when CORS or compression adds a field of its own, on both runtimes and also where `Vary` has several lines. On the Rust server a shared cache could give one visitor the copy of another.
