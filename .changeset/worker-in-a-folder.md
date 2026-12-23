---
"fyrqo": patch
---

Changes (Build): `pwa.serviceWorker` and `pwa.manifestPath` can name a folder, as in `/shop/sw.js`. Every build with one ended with `ENOENT`.

Changes (Build): an app with a manifest of its own in `public/` is not told any more that `pwa` has no icon.
