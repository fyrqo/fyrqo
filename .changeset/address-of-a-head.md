---
'fyrqo': minor
---

Changes (Pages): with `app.trailingSlash: 'always'`, the `url` that `head` gets ends with the slash, on every server. A canonical link made of `url.pathname` named an address that only redirects. `ctx.url` everywhere else and `ctx.path` are as before.

**What to do:** if your `head` adds the slash itself (`${url.pathname}/`), take it out.
