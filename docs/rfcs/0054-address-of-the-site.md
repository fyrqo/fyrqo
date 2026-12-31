# RFC 0054: The address of the site, written once

- Start date: 2026-12-31
- Author(s): axxra
- Status: implemented (2026-12-31; accepted on 2026-12-31)

## Summary

`app.site: 'https://acme.dev'` says where the site runs. Every page gets its canonical link from it, the build writes a
`sitemap.xml`, and `i18n.site` and `og.site` take it as their default.

## Motivation

A site in several languages has a canonical link and a sitemap: `i18n.site` gives them. A site in one language has
neither. Each of them writes the same `head` function and the same endpoint for the sitemap, and the first try is often
wrong: a canonical link without the slash of `trailingSlash: 'always'` names a redirect. The address itself stands in up
to three places, `i18n.site`, `og.site` and the app's own code.

## Design

**The canonical link.** With `app.site`, a page that is answered with a status below 400 has
`<link rel="canonical" href="https://acme.dev/about">`: the site, the address of the page with the slash that
`trailingSlash` gives it, and its query, as with `i18n`. A page or layout that sets one in its `head` keeps it. With
`i18n` nothing changes but the default: its links already do this for each language.

`trailingSlash: 'ignore'` writes this link today, with the origin of the request. With `app.site` it has the site's.

**The sitemap.** The build writes `sitemap.xml` with the prerendered pages. A page with `noindex` stays out. A
`public/sitemap.xml` or a route at `/sitemap.xml` of the app's own wins. So it is with `i18n` and `routing: 'none'`, where
all languages of a page have one address. Pages that only a server draws are not
in it: a build does not know their addresses. An app that has them writes the route itself, as today.

**One address.** `i18n.site` and `og.site` are for a site where they differ. Without them they are `app.site`. A
prerendered page has it in its `url`.

**On all servers.** TypeScript, Rust and Duoryn write the same link. The sitemap is a file, which all of them serve.

An app without `app.site` gets what it got before. Nothing is added to the scripts of a page.

## Drawbacks

- A page that shows the same thing for each query (`?utm_source=…`) names itself with that query. It says so with a link
  of its own. Without the query, `?page=2` would name the first page, and its entries would be lost to a search engine.

## Alternatives

- **`canonical: true` for each page.** It is right for nearly all pages, so nearly all would have to say it.
- **The origin of the request.** Behind a proxy, on a preview address or at a second domain it is not the site's.
- **Pages of a server in the sitemap.** They need a function that lists them, which is the endpoint that an app writes now.
