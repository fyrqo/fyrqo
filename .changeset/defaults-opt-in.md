---
'fyrqo': minor
---

Nothing that changes a response turns on unless the app sets it (RFC 0031 §2). Compression, `ETag`s, and the
`X-Content-Type-Options` and `Referrer-Policy` headers are now off by default, on both runtimes. Cross-site form posts
are still refused by default, and the new `app.csrf: false` turns that check off, on both runtimes.

What changes for you, with the one line that brings each old behaviour back:

- **Compression** is off in `fyrqo/serve` and the Rust server: `server: { compression: true }` (or its settings, as
  before).
- **`ETag` and 304 on pages and `json()` answers** are off: `app: { etag: true }`. `If-None-Match` is not answered
  without it.
- **`ETag` and 304 on static files** are off: `server: { static: { etag: true } }`. `Last-Modified` is unchanged.
- **`X-Content-Type-Options: nosniff`** is not sent: `security: { contentTypeOptions: 'nosniff' }`.
- **`Referrer-Policy: strict-origin-when-cross-origin`** is not sent:
  `security: { referrerPolicy: 'strict-origin-when-cross-origin' }`.
- `security: { preset: 'strict' }` still sends both headers, so apps that use the preset get the same headers as before.

New: `app.csrf` (default `true`). `app: { csrf: false }` lets form posts from any site reach pages with an `action` and
endpoints. `app.trustedOrigins` still lets in only the sites it lists. Realtime channels still refuse cross-site
connections.

New: `app.trailingSlash` (`'never'`, `'always'` or `'ignore'`), on both runtimes. The default, `'never'`, is the 308
from `/about/` to `/about` that every app had, so nothing changes. `'always'` sends `/about` to `/about/`; `'ignore'`
serves both and gives each page a canonical link to the URL without the slash. Prerendered pages on `fyrqo/serve` and
the Rust server follow it, Cloudflare's `assets.html_handling` follows `'never'` and `'always'`, and the Vercel build adds a CDN
redirect for `'always'`.
