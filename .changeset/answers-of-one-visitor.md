---
"fyrqo": patch
---

An answer to a `GET` that is one visitor's says so, on both servers, so that no CDN and no service worker keeps it for the next visitor. It is one visitor's when it read their session or a cookie they sent, when it sets a cookie, or when it is behind a `guard` and the request has a cookie or an `Authorization` header.

Changes (Requests): such a page goes out with `Cache-Control: private, no-cache` where nothing else sets that header. It said `no-cache` alone.

**What to do:** for an answer that everybody may have although it looks at the session or has a guard, say so in the route: `export const cache = 'public, no-cache'`. In an app whose hooks read the session on every request, this counts for every page of a signed-in visitor. A page without a guard that knows its visitor from `ctx.request.headers`, itself or by a hook, has to say `export const cache = 'private, no-cache'`.

Changes (Requests): such an answer of an endpoint has `Cache-Control: private` where nothing else sets that header. It had none.

Changes (Requests): every answer that ended the session or gave it a new id has the header `x-fyrqo-nav: session`. Only answers to the client router had it.
