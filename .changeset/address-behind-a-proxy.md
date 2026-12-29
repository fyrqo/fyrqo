---
"fyrqo": patch
---

Fixed: behind a proxy that takes HTTPS, code that runs in Duoryn read the address of the proxy's own request.
`ctx.url.origin`, `protocol`, `host`, `port` and `href` said `http:` and the inner host, where the JavaScript said what
`server.trustProxy`, `server.forwardedHeaders` and `server.forwardedHost` allow the proxy to name. So did the canonical and
`hreflang` links of a page without `i18n.site`. All of them follow the proxy now, as on the other runtimes. Where each language has a domain of its own and `server.trustProxy` is set, a page with a link
to another language stays JavaScript.

Fixed: a server with `telemetry()` no longer ends when its counts can't be read. It says so once, and the spans still go out.
