---
'fyrqo': minor
---

Everything Fyrqo does without being asked now has a switch, on both runtimes, and the docs list them under "On by default" in the configuration reference. New options:

- `app.viewport`: the content of the `<meta name="viewport">` tag, or `false` for no tag.
- `app.etag: false`: no `ETag` and no 304 on pages and `json()` responses.
- `app.islands.preload: false`: no `modulepreload` for `client:load` islands.
- `server.static.etag: false` and `server.static.lastModified: false`: no validators on static files.

Fixed: `fontPreloads: 0` preloaded every basic-Latin font of the stylesheet instead of none.
