---
"fyrqo": patch
---

However a request ends, both servers now send the same answer: with the headers and cookies the app set through `ctx`, and with nothing of an answer whose place it took.

Changes (Rust): on the Rust server, an error or a redirect that `handle` throws after `resolve` goes out with the headers and cookies that the hooks, the loaders and the handler set, as on the TypeScript server. Until now they were lost. After `resolve`, `ctx.locals` in `handle` has what the hooks added, too.

Changes (Requests): on the TypeScript server, a redirect or a JSON error in place of a page (thrown by an `after` hook, or by `handle` after `resolve`) has no `Content-Type: text/html`, `X-Accel-Buffering` or `Cache-Control` of that page any more.

Changes (Pages): an error page always has `Cache-Control: no-store`, on both servers. Until now a `Cache-Control` that the loader of a layout around it set won, so a cache could keep the error.

Changes (Rust): the short texts of the Rust server, such as `Cross-site form submission`, and `fyrqo::text()` in a crate have `Content-Type: text/plain;charset=UTF-8`, as `new Response('text')` does.

Changes (API): on the TypeScript server, a 405 of an endpoint goes without the `cache` of its `rules`, as on the Rust server.

Changes (Servers): a `Cache-Control` for pages in the config's `headers` is also on their 304 answers, and on the TypeScript server on the answers to `HEAD`. They said `no-cache`. And with the `etag()` plugin, a `json()` answer has its `ETag` also when the app set a header or a cookie through `ctx`.
