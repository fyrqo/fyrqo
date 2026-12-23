---
"fyrqo": patch
---

Changes (Servers): an answer that sets the session's cookie always says `Cache-Control: private, no-store` and has no `CDN-Cache-Control`, `Cloudflare-CDN-Cache-Control` or `Surrogate-Control`, on both servers. A rule in the config's `headers` won over that.
