---
"fyrqo": patch
---

Vercel's stored pages (`isr.pages`) know the languages of an app.

Changes (Hosts): on Vercel, a page in `isr.pages` has a stored copy for each language that has its own prefix in the path, also at a translated address (`/es/noticias`). Before, only the address in the config had one, and the build refused `/es/news`. With `routing: 'prefix'`, a stored page answered `503`.

Changes (Hosts): a build for Vercel stops when a page in `isr.pages` has several languages at one address (`i18n.routing` is `domain`, `query` or `none`). Vercel kept one of them for all readers.

**What to do:** in such an app, use `export const revalidate` in the page in place of `isr.pages`.
