---
title: Head & SEO
description: Titles, descriptions, Open Graph and link tags per page and layout. Server-rendered HTML that every crawler can read.
section: Data & server
order: 7
---

# Head & SEO

Every page is complete HTML from the server, so crawlers, link previews and readers see the full content without running JavaScript.

```tsx
export const head = {
  title: 'Pricing · Acme',
  description: 'Simple pricing for teams of every size.',
  meta: [
    { property: 'og:title', content: 'Pricing · Acme' },
    { property: 'og:image', content: 'https://acme.dev/og/pricing.png' },
    { name: 'twitter:card', content: 'summary_large_image' },
  ],
  links: [{ rel: 'canonical', href: 'https://acme.dev/pricing' }],
}
```

`head` can also be a function of the loaded data:

```ts
export const head = ({ data }: { data: Post }) => ({ title: `${data.title} · Blog`, description: data.excerpt })
```

Layouts and pages are merged from the root down. `title` and `description` are replaced by deeper levels, while `meta` and `links` accumulate.

## Site-wide tags

Favicons, theme colours and fonts go in `fyrqo.config.ts`:

```ts
export default defineConfig({
  app: {
    lang: 'en',
    head: '<link rel="icon" href="/favicon.svg" type="image/svg+xml"><meta name="theme-color" content="#FF6A00">',
  },
})
```

## Link preview images

Shared links show a large image only when the page has `og:image`. Turn on `og` and every prerendered page gets one,
drawn at build time from its own title and description.

First install what the images are drawn with: satori (layout), resvg (SVG to PNG) and the Inter font. They are
your app's dev dependencies, not Fyrqo's, and apps without `og` don't need them (`fyrqo add og` runs the same command):

```bash
bun add -d satori @resvg/resvg-wasm @fontsource/inter
```

Without them, a build with `og` stops with this command. Then turn it on:

```ts
// fyrqo.config.ts
export default defineConfig({
  og: { site: 'https://acme.dev', name: 'Acme', accent: '#ff7a1a', logo: 'static/logo.svg' },
})
```

The build writes `/og/<path>.png` (1200 × 630) for each page and adds `og:image`, `og:title`, `og:description`,
`og:url` and `twitter:card` (`summary_large_image`) to its HTML, leaving out any tag the page sets itself. A page with
its own `og:image` keeps it. `og.dir` names the folder (`og`). The build draws one preview at a time and releases
its image buffers before starting the next. It reuses files in `.fyrqo/cache/og` while the card data, template,
fonts and rendering options are unchanged.

For your own design, add `src/og.tsx`. It is an ordinary component, laid out with flexbox (the CSS subset
[satori](https://github.com/vercel/satori) supports):

```tsx
// src/og.tsx
export default function Card(p: { title: string; description: string; site: string }) {
  return (
    <div style="display:flex;flex-direction:column;justify-content:center;width:100%;height:100%;padding:80px;background:#fff">
      <div style="display:flex;font-size:72px;font-weight:700">{p.title}</div>
      <div style="display:flex;font-size:32px;color:#555">{p.description}</div>
    </div>
  )
}
```

Its props are `title`, `description`, `path`, `site`, `lang`, `width` and `height`. Every element with more than one
child needs `display:flex`. Fonts default to Inter 400 and 700; set `og.fonts` to TTF, OTF or WOFF files for others.
Pages rendered per request (not prerendered) get no generated image; set `og:image` in their `head`.

## What Fyrqo adds for you

- `<meta charset>` and a responsive `viewport`
- Your CSS: inlined when ≤ 14 KB (no render-blocking request), otherwise a hashed `<link>`
- A Speculation Rules script and `@view-transition` ([Instant navigation](/docs/navigation))
- `<link rel="preload">` for your main fonts' Latin subsets (no layout shift from late font swaps)
- `modulepreload` for `client:load` islands
- With [`i18n`](/docs/i18n): `<html lang dir>` for the page's locale, `hreflang` alternates for every locale and `x-default`, a canonical link (unless you set one), `og:locale`, and a translated title, description and meta content. Set `i18n.site` for absolute links and a `sitemap.xml` with every page's alternates
- Security headers, when [`security`](/docs/security) asks for them (`preset: 'strict'` turns them all on)

None of it is forced: each has a switch, listed under [On by default](/docs/config#on-by-default). The viewport tag takes
other content with `app.viewport: 'width=device-width, initial-scale=1, viewport-fit=cover'`.
