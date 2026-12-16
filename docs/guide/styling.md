---
title: Styling
description: Plain CSS, inlined automatically when small. Works with any design system. This site uses Prismora.
section: Data & server
order: 8
---

# Styling

Import CSS from a layout or component and Fyrqo bundles it:

```tsx title="src/routes/+layout.tsx"
import '../app.css'
```

At build time, all CSS is bundled and minified, and otherwise served as written: nesting, `light-dark()`, `:is()`, `oklch()` and the rest reach the browser unchanged, because every browser Fyrqo supports reads them (Baseline Widely available). Nothing is rewritten or prefixed for older browsers. If the result is **14 KB or less**, it's inlined into every page's `<head>`: the first paint needs no extra request. Larger CSS gets a hashed, immutable `<link>`. Change the threshold with `inlineCssLimit` in the config.

CSS imported from npm packages works too:

```ts
import '@prismora/elements/css/foundation.css'
import '@fontsource-variable/inter/index.css'
```

Fonts and images referenced with `url()` become hashed, immutable files under `/_fyrqo/`. They are never base64-inlined into the stylesheet, so browsers only download the font subsets a page uses. The basic-Latin subsets of your first three upright fonts are **preloaded** automatically, which removes late font swaps (layout shift).

TypeScript checks side-effect imports such as `import '../app.css'`. Fyrqo declares CSS imports in `.fyrqo/types/assets.d.ts`, which `fyrqo dev`, `fyrqo build` and `fyrqo sync` write; the starter's `tsconfig.json` already includes `.fyrqo/types`.

## Using a design system: Prismora

This site is built with [Prismora](https://www.prismora.design), a design system whose components are plain CSS classes. That's a perfect fit for Fyrqo, because static pages stay at 0 KB of JavaScript:

```tsx
<a class="pm-button" data-variant="solid" href="/docs">Get started</a>

<article class="pm-card" data-reveal>
  <div class="pm-card-body">…</div>
</article>
```

Prismora themes come from one seed colour. This site's theme is generated at build time:

```ts title="scripts/build-theme.ts"
import { buildThemeCss, defineTheme } from '@prismora/elements/theme'

const css = buildThemeCss(defineTheme({ seed: '#FF6A00', secondary: '#FF2D75', radius: 'soft' }))
```

## Dark mode without a flash

Apply the saved mode before first paint with a tiny inline script in `head`, then let an island change it later. This site does exactly that: see `ThemeControls` in the [source](https://github.com/fyrqo/site).

## Motion

Prefer CSS animations and scroll-driven animations over JavaScript. Always respect reduced motion:

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation: none !important; transition: none !important; }
}
```
