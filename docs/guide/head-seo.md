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
}
```

`head` can also be a function of the loaded data:

```ts
export const head = ({ data }: { data: Post }) => ({ title: `${data.title} · Blog`, description: data.excerpt })
```

Layouts and pages are merged from the root down. `title` and `description` are replaced by deeper levels, while `meta` and `links` accumulate.

The function gets the page's `url` as well, for a link to share.

## The address of your site

Say once where the site runs:

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'

export default defineConfig({ app: { site: 'https://acme.dev' } })
```

- **Canonical links.** Each page has a `<link rel="canonical">` with its address there, with the slash that
  [`app.trailingSlash`](/docs/routing) gives it. It tells search engines which address counts when a page answers at
  several, such as a preview address. The query is part of it, so `?page=2` stays a page of its own. A page or layout with a
  canonical link in its `head` keeps that one, and error pages have none.
- **`sitemap.xml`.** The build lists the [prerendered](/docs/rendering) pages in it, without those with a `robots` tag that
  says `noindex`. A `public/sitemap.xml` or a route at `/sitemap.xml` of your own takes its place. Write that route when
  pages come from a server, whose addresses the build does not know. Name the file in your `public/robots.txt`:
  `Sitemap: https://acme.dev/sitemap.xml`.
- **Everything else that needs the address.** A prerendered page is rendered once, by the build, and has the site in its
  `url`. `i18n.site` and `og.site` are the same site unless you set them.

With [`i18n`](/docs/i18n), the canonical link and the sitemap are those of each language.

Without any of these settings, the `url` of a prerendered page starts with `http://localhost`, and the build names the
pages whose links or tags hold that address.

## Structured data

Search engines read [structured data](https://schema.org) from a script element of the page. Write it in the component:

```tsx title="src/routes/articles/[slug]/+page.tsx"
import type { PageProps } from 'fyrqo'

export const loader = async () => ({ title: 'Opening hours', day: '2026-12-31' })

export default function Article({ data }: PageProps<'/articles/[slug]'>) {
  const about = { '@context': 'https://schema.org', '@type': 'Article', headline: data.title, datePublished: data.day }
  return (
    <article>
      <h1>{data.title}</h1>
      <script type="application/ld+json">{JSON.stringify(about)}</script>
    </article>
  )
}
```

The server writes the text so that no value can end the script. A `script-src` of your policy does not apply to it, as a
browser does not run it.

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

Turn on `og` to add social tags to prerendered pages. Choose existing files or draw cards at build time.
Pages rendered per request can set their own `og:image` in `head`.

### Using prebuilt images

```ts title="fyrqo.config.ts"
export default defineConfig({
  og: { mode: 'files', site: 'https://example.org', dir: 'previews' },
})
```

Put the home image at `public/previews/index.png` and the image for `/help/start` at
`public/previews/help/start.png`. The default directory is `og`. Use an explicit `og:image`
in the page head for another path or format. Without one, an existing `twitter:image`
takes precedence over the conventional file. Include the files in that app's
[public assets](/docs/services#public-assets). No drawing packages or fonts are required.

The build preserves the image bytes and existing tags. It fills missing Open Graph and
Twitter tags from the page and reads local raster headers for type and dimensions
(PNG, JPEG, WebP, GIF and AVIF). This check does not decode the pixels. The build checks
each local image, including a separate Twitter image. With multiple `og:image` tags,
provide per-image dimensions and types explicitly. External HTTP(S) images stay external
and the build never fetches them. Set `app.site` or an absolute canonical link so the build
can identify same-origin URLs and make generated links absolute.

By default, a missing or invalid local image fails the build with the affected routes and paths.
Use `og.missing: 'warn'` to list the problems and leave those pages unchanged.

### Drawing images

`og: true` and `og.mode: 'render'` draw cards from each page's title and description. The renderer
can replace matching output files. Install satori (layout), resvg (SVG to PNG) and the Inter font
as dev dependencies in your app. `fyrqo add og` runs the same command.

```bash
bun add -d satori @resvg/resvg-wasm @fontsource/inter
```

With the renderer installed, configure the card.

```ts
// fyrqo.config.ts
export default defineConfig({
  og: { site: 'https://acme.dev', name: 'Acme', accent: '#ff7a1a', logo: 'public/favicon.svg' },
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
child needs `display:flex`.

Fonts default to Inter 400 and 700, with the Latin, Vietnamese, Greek and Cyrillic letters `@fontsource/inter` has. For
other letters (Japanese, Arabic, emoji) or another look, list TTF, OTF, WOFF or WOFF2 (satori 0.55 or later) files in `og.fonts`, each like
`{ path: 'src/fonts/NotoSansJP-Bold.ttf', name: 'Noto Sans JP', weight: 700 }`. The list replaces Inter. A letter that
one file lacks comes from the next that has it. Name a file for each weight: a variable font is drawn in one, and the build
says so.

When no font has a letter, the picture shows a box in its place, and the build names the page and the letters.

## What Fyrqo adds for you

- `<meta charset>` and a responsive `viewport`
- Your CSS: inlined when ≤ 14 KB (no render-blocking request), otherwise a hashed `<link>`
- A Speculation Rules script and `@view-transition` ([Instant navigation](/docs/navigation))
- `<link rel="preload">` for your main fonts' Latin subsets (no layout shift from late font swaps)
- `modulepreload` for `client:load` islands
- With [`i18n`](/docs/i18n): `<html lang dir>` for the page's locale, `hreflang` alternates for every locale and `x-default`, a canonical link (unless you set one), `og:locale`, and a translated title, description and meta content. Set [`app.site`](#the-address-of-your-site) for absolute links and a `sitemap.xml` with every page's alternates
- With [`app.site`](#the-address-of-your-site): a canonical link on every page and a `sitemap.xml`
- Security headers, when the [`securityHeaders()`](/docs/security) plugin is listed (`preset: 'strict'` turns them all on)

None of it is forced: each has a switch, listed under [On by default](/docs/config#on-by-default). The viewport tag takes
other content with `app.viewport: 'width=device-width, initial-scale=1, viewport-fit=cover'`.
