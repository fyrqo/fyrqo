---
'fyrqo': minor
---

`assetsPrefix` moves the files the build writes, and the URL prefix they are served under, from `/_fyrqo/` to a path of your choice: island code and shared chunks, the stylesheet with its fonts and images, the images `<Image>` encodes (`img/`), the catalog chunks of translated islands (`i18n/`), the client router and its loading pages. Both runtimes follow it: `server.static.immutablePrefix` defaults to it, and the service worker and the adapters' `_headers` and routing rules use it. With the default, a build writes what it wrote before. Realtime channels stay at `/_fyrqo/ch/<name>`, which is part of the protocol with clients built elsewhere.

Adapter authors: the context has `assetsPrefix`.
