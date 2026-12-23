---
"fyrqo": patch
---

Vercel's stored pages (`isr.pages`) know the languages of an app.

Changes (Hosts): with a language prefix in the path, a page in `isr.pages` has a stored copy for each language, also at a translated address (`/es/noticias`). Before, only the address in the config had one, and the build refused `/es/news`. With `routing: 'prefix'`, a stored page answered `503`.

Changes (Hosts): the build stops when one address has several languages (`routing` `domain`, `query` or `none`). Vercel kept one of them for all readers.

**What to do:** in such an app, use `export const revalidate` in the page in place of `isr.pages`.
