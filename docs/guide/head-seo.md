---
title: Head & SEO
description: Titles, descriptions, Open Graph and link tags per page and layout. Server-rendered HTML that every crawler can read.
section: Data & server
order: 6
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

## What Fyrqo adds for you

- `<meta charset>` and a responsive `viewport`
- Your CSS: inlined when ≤ 14 KB (no render-blocking request), otherwise a hashed `<link>`
- A Speculation Rules script and `@view-transition` ([Instant navigation](/docs/navigation))
- `<link rel="preload">` for your main fonts' Latin subsets (no layout shift from late font swaps)
- `modulepreload` for `client:load` islands
- Security headers: `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`
