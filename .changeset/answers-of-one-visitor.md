---
"fyrqo": patch
---

Changes (Requests): a `GET` answer that is one visitor's says so, on both servers. Where nothing else sets `Cache-Control`, a page goes out with `private, no-cache` instead of `no-cache`, and an endpoint with `private` instead of no header, when it read the visitor's session or a cookie they sent, when it sets a cookie, or when it is behind a `guard` and the request has a cookie or an `Authorization` header. A CDN or a service worker keeps no such answer for the next visitor.

**What to do:** for an answer that everybody may have although it looks at the session or has a guard, say so in the route: `export const cache = 'public, no-cache'`. In an app whose hooks read the session on every request, this counts for every page of a signed-in visitor. A page without a guard that knows its visitor from `ctx.request.headers`, itself or by a hook, has to say `export const cache = 'private, no-cache'`.

Changes (Requests): every answer that ended the session or gave it a new id has the header `x-fyrqo-nav: session`. Only answers to the client router had it.
