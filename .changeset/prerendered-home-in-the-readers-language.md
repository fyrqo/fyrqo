---
"fyrqo": patch
---

Changes (Languages): Fyrqo's own servers (both runtimes) choose the language of a prerendered page whose address names none, as they do for a rendered one. With prefix routing, `/` and the `neutralPaths` were always sent from the file in the source language, whatever the reader had chosen: now the saved cookie and `Accept-Language` decide, and a reader of another language is redirected to the page in it, with the query kept. The answer says so in `Vary`; with `neutralPaths` or `persistCountry` it is `private, no-store`. Hosts that send files before they run the app (Vercel, Netlify, Cloudflare, static hosts) still send the source's page: leave `prerender` off there for a page that should choose.
