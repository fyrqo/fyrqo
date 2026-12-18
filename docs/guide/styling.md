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

Rules come in import order, the same on every build: `src/app.css` first, then the root layout's imports, then each route's (by folder name: its layouts, then its page), each module's imports in the order they are written, a file where it is first imported.

The `css` options change how the build writes it (the dev server always writes one stylesheet, unminified):

```ts title="fyrqo.config.ts"
export default defineConfig({
  css: {
    split: true, // a shared stylesheet plus one per route (default false: one for the app)
    shared: 0.5, // with split: a file more than half the routes use is shared
    warnConflicts: true, // with split: warn when the cascade order changes for a page
    transpile: false, // true asks Bun to target Chrome 80 and Safari 14
    minify: true, // false: keep comments and whitespace
  },
})
```

## One stylesheet, or one per page

By default every page links the same stylesheet: the whole app's CSS, cached once. With `css: { split: true }` each page loads only the CSS it uses:

- The **shared** sheet holds `src/app.css`, the CSS of the root layout, of `+error`, `+404` and `+loading` files and their layouts (they can show on any page), and every file more than `css.shared` of the routes import (`0.5` by default; `1` shares only the files above, `0` shares everything).
- Each route gets **its own** sheet with the rest of the CSS its layouts, page and components import, in their import order. Routes with the same CSS share one file. A route with nothing of its own links only the shared sheet.
- `inlineCssLimit` applies to each sheet. A small route sheet is inlined in that route's pages unless the [style policy](/docs/security#content-security-policy) requires hashes. In that case the page links its own sheet.
- A page links the shared sheet first and its own after it, so its own rules still win over shared ones of equal specificity. Both runtimes write the same links.
- With client navigation, the router loads the next page's sheet before it swaps the page (at most `navigation.cssTimeout`, 3 seconds by default), so a page never shows unstyled. A hovered or visible link's page has its sheet fetched ahead with the page.

What can change is the order of two files that only some routes import: one stylesheet had them in one global order, and now each page has them in its own import order. When two such files style the same selector and a page now gets them the other way round, the build warns and names the pages. Import both from one shared component, or give them distinct `@scope` boundaries. The check compares a selector within its enclosing scopes, including inside `@media` rules. It cannot tell whether different selectors or scopes overlap at runtime. `css.warnConflicts: false` turns the warning off.

For independent sections, set `css: { split: true, shared: 1 }` and import section CSS from a
nested `(group)/+layout.tsx`. Two pages with that layout and no other CSS reuse one route sheet.
A page with extra CSS gets a combined route sheet in import order. The layout rules then occur in
both outputs. To keep the cascade predictable, put a common layer order such as
`@layer reset, base, components, pages;` in `src/app.css` and put rules inside the corresponding
layers. Check the affected pages before silencing an order warning.

The size budget (`budgets.css`) measures the shared sheet plus the largest route sheet.
[Check individual routes](/docs/cli#checking-individual-pages-in-ci) with `--report files`.

## Lowering for older browsers

For older browsers, `css: { transpile: true }` asks Bun to target Chrome 80 and Safari 14.
Bun flattens nested rules and converts media ranges such as `(width >= 640px)` to `(min-width: 640px)`.
This may increase the stylesheet size. With the default setting, Fyrqo keeps the syntax you wrote.

The features Bun can rewrite depend on its version. For example, Bun 1.4 rewrites `light-dark()`
with custom properties. Bun 1.5 can leave it in place even with older targets. Put a fallback
declaration before the modern value and test your oldest supported browser.

```css
.card {
  color: #111;
  color: light-dark(#111, #eee);
}
```

CSS imported from npm packages works too:

```ts
import '@prismora/elements/css/foundation.css'
import '@fontsource-variable/inter/index.css'
```

Fonts and images referenced with `url()` become hashed, immutable files under `/_fyrqo/`. They are never base64-inlined into the stylesheet, so browsers only download the font subsets a page uses. The basic-Latin subsets of your first three upright fonts are **preloaded** automatically, which removes late font swaps (layout shift).

TypeScript checks side-effect imports such as `import '../app.css'`. Fyrqo declares CSS imports in `.fyrqo/types/assets.d.ts`, which `fyrqo dev`, `fyrqo build` and `fyrqo sync` write; the starter's `tsconfig.json` already includes `.fyrqo/types`.

## Using a design system: Prismora

[Prismora](https://www.prismora.design) offers CSS classes and interactive custom elements.
Use `bunx @prismora/cli init --framework fyrqo` from your app root. Review its changes to the
root layout, scripts and theme. The foundation and generated theme belong in the root layout.
Edit the theme configuration and run `bunx prismora theme build` to regenerate the CSS.

For a static link, import `@prismora/elements/css/components/button.css` and use the CSS class.

```tsx
<a class="pm-button" data-variant="solid" href="/docs">Get started</a>
```

For an interactive control, register the element in the island that uses it. Put the directive
at the top of a component module such as `src/components/Counter.tsx`.

```tsx
'use island'
import { signal } from 'fyrqo'
import '@prismora/elements/button'

export function Counter() {
  const count = signal(0)
  return <pm-button onClick={() => count.value++}>Count {count.value}</pm-button>
}
```

Import the component into a page and render `<Counter client:load />`. The framework sends the
markup with the page and attaches the handler in the browser. To fill a named slot, place the
island inside an element such as `<div slot="end"><Counter client:load /></div>`.

When a `<Show>` opens, Fyrqo creates the elements in the page's document before setting their
properties. A registered element's `value` setter receives later writes in the same event handler.
Check the property or the rendered text. A component may leave the HTML attribute unchanged.

## Dark mode without a flash

Apply the saved mode before first paint with a tiny inline script in `head`, then let an island change it later. This site does exactly that: see `ThemeControls` in the [source](https://github.com/fyrqo/site).

## Motion

Prefer CSS animations and scroll-driven animations over JavaScript. Always respect reduced motion:

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation: none !important; transition: none !important; }
}
```
