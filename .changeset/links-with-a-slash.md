---
"fyrqo": patch
---

With `app.trailingSlash: 'always'`, the links that Fyrqo writes to your pages end with a slash too.

Changes (Languages): with `app.trailingSlash: 'always'`, the canonical link, the language links and the sitemap name `/en/about/`. They named `/en/about`, which is only a redirect to it. So did the page at `/` of an export with `prefix` routing.

Changes (Build): with `app.trailingSlash: 'always'`, the start page, `offline.fallback` and `offline.precache` of `pwa` name each page with its slash. Before, a page from `offline.precache` opened offline only after a first visit.
