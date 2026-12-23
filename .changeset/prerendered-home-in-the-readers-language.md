---
"fyrqo": patch
---

Changes (Languages): Fyrqo's own servers (both runtimes) choose the language of a prerendered page whose address names none (`/` with prefix routing, and the neutral paths), as they do for a rendered one. The cookie of the reader's choice decides, then the languages of the browser, and a reader of another language is redirected (`302`) to the page in it. Everybody got the file in the source language, whatever they had chosen.

**What to do:** nothing on Fyrqo's own servers. Hosts that send files before they run the app (Vercel, Netlify, Cloudflare, static hosts) still send the source's page: leave `prerender` off there for a page that should choose.

Changes (Languages): the `Location` for a reader of another language at a prerendered `/` is the home page in that language, with the query kept.

Changes (Languages): a prerendered page that is chosen by the reader's language names `Cookie` and `Accept-Language` in its `Vary` header, for the caches in front of the app.

Changes (Languages): in an app with `neutralPaths` or `persistCountry`, a prerendered page whose address names no language is answered with `private, no-store`, as a rendered one is.

Changes (Languages): a reader who is redirected from a prerendered `/` gets no `Last-Modified`. Only the file in the source language has that date.

Changes (Languages): a reader who is redirected from a prerendered `/` gets no `Accept-Ranges`: there is no file to read in parts.
