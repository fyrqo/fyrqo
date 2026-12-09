---
'fyrqo': minor
'@fyrqo/config': minor
'@fyrqo/server': minor
'@fyrqo/serve': minor
'@fyrqo/spec': minor
'@fyrqo/dom': minor
'@fyrqo/adapter-utils': minor
'@fyrqo/adapter-static': minor
'@fyrqo/adapter-cloudflare': minor
'@fyrqo/adapter-netlify': minor
---

Response headers and security from the config, the same on every host and both runtimes (RFC 0001):

- `headers`: rules by path (`{ '/*': { 'X-Robots-Tag': 'noindex' } }`, `null` removes) for pages, endpoints and files, and in `_headers` on static hosts.
- `security`: `X-Content-Type-Options` and `Referrer-Policy` (on by default, as before), and, when asked for, `Strict-Transport-Security`, `X-Frame-Options`, `Cross-Origin-Opener-Policy`, `Permissions-Policy` and a Content Security Policy with the hashes of every inline script Fyrqo writes, computed at build time, so it works for prerendered, rendered, streamed and cached pages alike.
- Streamed regions end with `<fyrqo-swap>` instead of an inline script each, so a page's inline scripts are the same on every request.
- Removed: `noTransform` (it also stopped Cloudflare's compression). Write `{ '/*': { 'Cache-Control': '…, no-transform' } }` if you need the header.
