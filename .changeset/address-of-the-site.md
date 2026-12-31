---
"fyrqo": minor
---

Changes (Pages): `app.site: 'https://acme.dev'` says once where the site runs (RFC 0054). Each page gets its canonical link from it, with the slash of `app.trailingSlash`, unless its `head` has one. The build writes a `sitemap.xml` of the prerendered pages, without those with `noindex`, unless the app has one itself. Before, both came with `i18n` only. `i18n.site` and `og.site` take it as their default, and a prerendered page has it in its `url`.

A site with `i18n` and `routing: 'none'`, whose languages share their addresses, gets a `sitemap.xml` too. With `i18n.site`, a route of your own at `/sitemap.xml` that a server answers is no longer hidden by the file that the build writes.
