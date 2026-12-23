---
"fyrqo": patch
---

However a request ends, both servers now send the same answer: with the headers and cookies the app set through `ctx`, and with nothing of an answer whose place it took.

Changes (Rust): on the Rust server, an error or a redirect that `handle` throws after `resolve` goes out with the headers and cookies that the hooks, the loaders and the handler set, as on the TypeScript server. Until now they were lost. After `resolve`, `ctx.locals` in `handle` has what the hooks added, too.

Changes (Requests): on the TypeScript server, a redirect or a JSON error in place of a page (thrown by an `after` hook, or by `handle` after `resolve`) has no `Content-Type: text/html`, `X-Accel-Buffering` or `Cache-Control` of that page any more.

Changes (Pages): an error page always has `Cache-Control: no-store`, on both servers. Until now a `Cache-Control` that the loader of a layout around it set won, so a cache could keep the error.

Changes (Rust): the short texts of the Rust server, such as the one that refuses a form of another site, and those that a crate sends with text() have `Content-Type: text/plain;charset=UTF-8`, as on the TypeScript server. They had none.

Changes (Rust): an answer of the Rust server with such a short text names `accept-encoding` in its `Vary` header, as every text that may be compressed does.

Changes (API): on the TypeScript server, the 405 of an endpoint has no `Cache-Control` from the `cache` of its rules any more, as on the Rust server. So nothing in front of the app keeps it.

Changes (Servers): a `Cache-Control` for pages in the config's `headers` is also on their 304 answers, and on the TypeScript server on the answers to `HEAD`. They said `no-cache`.

Changes (Servers): on the TypeScript server with the etag plugin, an answer made with json() has its `ETag` also when the app set a header or a cookie for it. So a client that has the answer already gets a 304.

Changes (Servers): on the TypeScript server, an answer made with json() for which the app set a header or a cookie goes out without `Content-Encoding` when it is only a few bytes long. Compressed, it was longer.
