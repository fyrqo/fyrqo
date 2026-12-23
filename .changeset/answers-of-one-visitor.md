---
"fyrqo": patch
---

Changes (Requests): a `GET` answer that is one visitor's says so, on both servers. Where nothing else sets `Cache-Control`, a page that read the visitor's session or a cookie he sent, or that sets a cookie, goes out with `private, no-cache` instead of `no-cache`, and an endpoint with `private` instead of no header. A CDN or a service worker keeps no such answer for the next visitor.

**What to do:** for an answer that everybody may have although it looks at the session, say so in the route: `export const cache = 'public, no-cache'`. In an app whose hooks read the session on every request, this counts for every page of a signed-in visitor.

Changes (Requests): every answer that ended the session or gave it a new id has the header `x-fyrqo-nav: session`. Only answers to the client router had it.
