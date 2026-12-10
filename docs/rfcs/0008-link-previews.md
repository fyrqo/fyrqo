# RFC 0008: Link preview images

- Start date: 2026-12-10
- Author(s): axxra
- Status: accepted (asked for by the maintainer, for www.fyrqo.com and www.prismora.design)
- Tracking issue: —

## Summary

`og: true` in `fyrqo.config.ts` gives every prerendered page a 1200 × 630 PNG preview image, drawn at build time from
the page's own `<title>` and description, and the `og:` and `twitter:` tags that point to it. The card is the
built-in one (site name, title, description, path; colours, logo and fonts configurable) or the app's own component
in `src/og.tsx`.

## Motivation

A shared link shows a large image on X, LinkedIn, Slack, Discord, iMessage and the rest only when the page has
`og:image`. Making one per page by hand does not happen, so most pages share with no image or one generic image.
Both of our sites had to write their own generator (satori + resvg, a script, a list of pages). Every app would
repeat that work.

## Design

- **Opt-in.** `og: true` or `og: { … }`. Without it nothing changes: no step, no dependency loaded.
- **When.** After prerendering, on the HTML files: the pages `prerender` writes, and the pages `@fyrqo/adapter-static`
  writes (through a `previews` callback in the adapter context, like `icons`). Both runtimes are covered because the
  step reads HTML, not route modules. Pages rendered per request get no generated image; they can set `og:image`
  in `head`.
- **What a card is drawn from.** `og:title` else `<title>`, `og:description` else the description, the URL path,
  `<html lang>`, and the site name: `og.name`, else what follows the last `|`, `–` or `—` of the title (which is then
  cut from the card's title).
- **The card.** `src/og.tsx` (or `og.template`) default-exports a component taking `{ title, description, path, site,
  lang, width, height }`. It is compiled with the server compiler and rendered to HTML, then satori lays it out (flexbox
  and the subset of CSS satori supports) and resvg rasterises it. Without one, the built-in card is used.
- **Fonts.** satori needs font files (TTF, OTF or WOFF). Default Inter 400 and 700, shipped with the CLI; `og.fonts`
  replaces them.
- **Tags.** `og:title`, `og:description`, `og:type`, `og:url`, `og:image` (+ width, height, type, alt),
  `twitter:card` = `summary_large_image`, `twitter:image`. A tag the page already has is never added again, and a
  page with its own `og:image` gets no generated image.
- **Absolute URLs.** Crawlers need them: `og.site`, else the origin of the page's canonical link, else relative with
  one warning.
- **Files.** `/og/<path>.png` (`/og/index.png` for `/`), under the client output, so every adapter serves them.
- **Cache.** `.fyrqo/cache/og/<hash>.png`, keyed by the card input, the template source, the options and the fonts:
  a build redraws only the pages whose title or description changed.
- **Costs.** satori, resvg (wasm, already used for icons) and Inter are dependencies of the CLI only. Nothing is
  added to the client or the server bundle.

## Alternatives

- **Images at request time** (an endpoint that draws on demand): needs satori and resvg in the server bundle and on
  every host, and a cache. Build time covers static sites, which is where most previews are shared from; a request
  time mode can come later behind the same template.
- **A headless browser** to screenshot an HTML card: full CSS, but a browser in every build and seconds per page.

## Resolved questions

- satori-html was not used: it fails under Bun (its HTML parser's selector code throws). Fyrqo parses the card HTML
  into satori's element tree itself (`toNodes` in `packages/cli/src/og.ts`), which also keeps a dependency out.
