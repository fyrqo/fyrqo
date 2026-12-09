---
'@fyrqo/adapter-utils': patch
'@fyrqo/adapter-static': patch
'@fyrqo/adapter-cloudflare': patch
'@fyrqo/adapter-netlify': patch
---

An app's own `public/_headers` (security headers, CORS, caching rules) is kept: the static, Cloudflare and Netlify adapters wrote their `_headers` over it. Their rules now come first and the app's after them.
