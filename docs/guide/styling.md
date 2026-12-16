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

The `css` options change how the build writes it (the dev server always writes one stylesheet):

```ts title="fyrqo.config.ts"
export default defineConfig({
  css: {
    split: true, // a shared stylesheet plus one per route (default false: one for the app)
    shared: 0.5, // with split: a file more than half the routes use is shared
    warnConflicts: true, // with split: warn when the cascade order changes for a page
  },
})
```

### One stylesheet, or one per page

By default every page links the same stylesheet: the whole app's CSS, cached once. With `css: { split: true }` each page loads only the CSS it uses:

- The **shared** sheet holds `src/app.css`, the CSS of the root layout, of `+error`, `+404` and `+loading` files and their layouts (they can show on any page), and every file more than `css.shared` of the routes import (`0.5` by default; `1` shares only the files above, `0` shares everything).
- Each route gets **its own** sheet with the rest of the CSS its layouts, page and components import, in their import order. Routes with the same CSS share one file. A route with nothing of its own links only the shared sheet.
- `inlineCssLimit` applies to each sheet: a small route sheet is inlined in that route's pages.
- A page links the shared sheet first and its own after it, so its own rules still win over shared ones of equal specificity. Both runtimes write the same links.
- With client navigation, the router loads the next page's sheet before it swaps the page (at most `navigation.cssTimeout`, 3 seconds by default), so a page never shows unstyled. A hovered or visible link's page has its sheet fetched ahead with the page.

What can change is the order of two files that only some routes import: one stylesheet had them in one global order, and now each page has them in its own import order. When two such files style the same selector and a page now gets them the other way round, the build warns and names the pages. Import both from one shared component, or `@scope` them. `css.warnConflicts: false` turns the warning off.

The size budget (`budgets.css`) then measures what one page loads at most: the shared sheet plus the largest route sheet.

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
