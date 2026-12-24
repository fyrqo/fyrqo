---
"fyrqo": patch
---

A site's own forms and channels are no longer refused as cross-site behind a proxy that ends HTTPS, or on pages with `Referrer-Policy: no-referrer`.

Changes (Requests): the check of [cross-site posts](/docs/security#cross-site-form-posts) goes by `Sec-Fetch-Site` first, on both servers, also for channels. A post that the browser calls `same-origin` passes whatever its `Origin` says, and one that it calls `cross-site` is refused unless `app.trustedOrigins` has its origin. Before, `Origin` alone decided. So `Origin: null`, and an `https` page of a server that sees `http`, got a `403`. A WebSocket needs `server.trustProxy` there as before, because Chrome does not say where it comes from. Without it, channels use their event stream.

Changes (Servers): the log says once that `server.trustProxy` is missing when a page comes from `https` and the server sees `http`.
