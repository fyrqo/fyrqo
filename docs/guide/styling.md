---
title: Styling
description: Plain CSS, inlined automatically when small. Works with any design system. This site uses Prismora.
section: Data & server
order: 8
---

# Styling

Import CSS from a layout or component and Fyrqo bundles it:

```tsx title="src/routes/+layout.tsx"
import type { LayoutProps } from 'fyrqo'
import '../app.css'

export default function Layout(props: LayoutProps<'/'>) {
  return <main>{props.children}</main>
}
```

At build time, all CSS is bundled and minified, and otherwise served as written: nesting, `light-dark()`, `:is()`, `oklch()` and the rest reach the browser unchanged, because every browser Fyrqo supports reads them (Baseline Widely available). Nothing is rewritten or prefixed for older browsers. If the result is **14 KB or less**, it's inlined into every page's `<head>`: the first paint needs no extra request. Larger CSS gets a hashed, immutable `<link>`. Change the threshold with `inlineCssLimit` in the config.

Rules come in import order, the same on every build: `src/app.css` first, then the root layout's imports, then each route's (by folder name: its layouts, then its page), each module's imports in the order they are written, a file where it is first imported. A stylesheet that only browser code imports, such as the one of a dialog that `onClick` loads with `import()`, comes after them.

The `css` options change how it is written. The dev server follows them too, unminified, so a page looks there as it will in production:

```ts title="fyrqo.config.ts"
export default defineConfig({
  css: {
    split: true, // a shared stylesheet plus one per route (default false: one for the app)
    shared: 0.5, // with split: a file more than half the routes use is shared
    warnConflicts: true, // with split: warn when the cascade order changes for a page
    missing: 'warn', // a page uses a class whose rules only other routes or named apps load ('error' stops the build)
    transpile: false, // true asks Bun to target Chrome 80 and Safari 14
    minify: true, // false: keep comments and whitespace
  },
})
```

## One stylesheet, or one per page

By default every page links the same stylesheet: the whole app's CSS, cached once. With `css: { split: true }` each page loads only the CSS it uses:

- The **shared** sheet holds `src/app.css`, the CSS of the root layout, of `+error`, `+404` and `+loading` files and their layouts (they can show on any page), and every file more than `css.shared` of the routes import (`0.5` by default; `1` shares only the files above, `0` shares everything).
- Each route gets **its own** sheet with the rest of the CSS its layouts, page and components import, in their import order, with the CSS of what they load on a click. Routes with the same CSS share one file. A route with nothing of its own links only the shared sheet.
- `inlineCssLimit` applies to each sheet. A small route sheet is inlined in that route's pages unless the [style policy](/docs/security#content-security-policy) requires hashes. In that case the page links its own sheet.
- A page links the shared sheet first and its own after it, so its own rules still win over shared ones of equal specificity. Both runtimes write the same links.
- With client navigation, the router stages missing sheets without applying them. It swaps after they load, fail or reach `navigation.cssTimeout` (3 seconds by default). A failed or slow stylesheet may still leave a page unstyled. A new navigation discards pending links. Prefetching a page loads its HTML only, not its sheets.

What can change is the order of two files that only some routes import: one stylesheet had them in one global order, and now each page has them in its own import order. When two such files set the same property of a selector and a page now gets them the other way round, the build warns and names the pages. Import both from one shared component, or give them distinct `@scope` boundaries. The check compares a selector within its enclosing scopes, including inside `@media` rules, and counts a shorthand with its parts (`border` and `border-top-color`). Custom properties conflict only with themselves. It cannot tell whether different selectors or scopes overlap at runtime. `css.warnConflicts: false` turns the warning off.

### A page without its styles

With `split`, a component that does not import its own stylesheet is styled only on the routes where something else imports it. The dev server shows such a page unstyled, as the build does. The build also reads each prerendered page and warns about a class whose rules are bundled for other routes only:

```txt
[fyrqo] css.split: / uses `.demo-box` (src/components/Box.tsx) without its rules: src/components/box.css is loaded on other routes only. Import it in src/components/Box.tsx.
```

In a project with [named apps](/docs/services), the build of one app also looks at the pages of the others, without bundling them. It names the app that loads the stylesheet, when a page of that app shows the same component. This works without `split` too:

```txt
[fyrqo] css.missing: / uses `.demo-box` (src/components/Box.tsx) without its rules: src/components/box.css is loaded in the service dapp only. Import it in src/components/Box.tsx.
```

`css: { missing: 'error' }` stops the build, for CI, and `false` turns the check off. A class without any rules is not reported. The check reads the HTML of the build, so it does not know pages that are rendered on request, nor classes that an island adds in the browser.

## Reusing layout styles

When pages under a layout import different CSS, `split: true` repeats the layout rules in
each combined page sheet. Use `split: 'layout'` for independent sections that visitors move
between frequently.

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  css: { split: 'layout' },
  inlineCssLimit: 0, // optional, give even small sheets a cacheable URL
})
```

Import `./section.css` in `src/routes/(tools)/+layout.tsx`. Give the pages below it
different styles. The route scanner already knows the layout chain, including pathless groups
and parameterized routes. No URL rules are needed.

| Page | Applied styles in order |
| --- | --- |
| `/` outside the group | Shared |
| `/list` under `(tools)` | Shared, section, list |
| `/edit` under `(tools)` | Shared, section, edit |
| `/help` under `(tools)` with no page CSS | Shared, section |

Nested layouts that always travel together use one sheet. A single page or a group with
identical imports keeps a combined sheet. When splitting would change stylesheet scope or
duplicate a dependency during transpilation, the build keeps the combined page sheet.
The same inline limit and style policy apply to each sheet on both server runtimes.

In layout mode `css.shared` defaults to `1` so even popular sections stay local. Set it
explicitly to promote common files by usage. App, root layout, loading and boundary styles
stay shared. To keep the cascade predictable, put a common layer order such as
`@layer reset, base, components, pages;` in `src/app.css` and put rules in the corresponding
layers. Check the affected pages before silencing an order warning.

Extra requests and separate compression dictionaries can cost more on a first visit.
Compare cold and repeat visits. The CSS budget uses the shared Brotli bytes plus the largest
sum of individually compressed sheets for one route. [Check individual routes](/docs/cli#checking-individual-pages-in-ci)
with `--report files`. Development continues to use one sheet.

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

The native CSS bundler resolves local `@import` rules after layer order declarations such as
`@layer base, page;`. It preserves their order and conditions, including imports in nested files.

CSS imported from npm packages works too:

```ts
import '@prismora/elements/css/foundation.css'
import '@fontsource-variable/inter/index.css'
```

Local fonts and images in `url()` and `image-set()` are embedded up to the configured
`cssAssetInlineLimit` (2048 bytes by default). Larger files, including SVG sprites, get a hashed
URL under `/_fyrqo/`. Fragments such as `#symbol` survive extraction. Set the limit to `0`
to use separate files. A bare CSS import resolves beside the stylesheet before falling back to
a package. Imports under different conditions keep their media queries and layers. Remote
imports stay at the top of the bundle. Use a top-level remote import for anonymous layers
or nested media queries. A path from the root of the site names a file in `public/`, and the browser
loads it: `@import "/fonts/site.css"`. The basic-Latin subsets of your first three upright fonts are **preloaded** automatically, which removes late font swaps (layout shift).

Escapes, quotes and comments are read as a browser reads them, so class names such as Tailwind's
`content-['(']` hide no file. Put quotes around a path with spaces, quotes or parentheses:
`url("./my photo.png")`. The build names each `url()` that browsers skip and each file type it does
not know.

The build stops at a `{`, `(`, comment or text without an end and at a `}` too many, and names the
file and the line. A browser would only lose the rest of that file, but in one stylesheet with the
others it takes their rules too. In a package's stylesheet, which you cannot repair, it is a warning:
the build closes it at the end of that file, so nothing after it is lost. An `@import` that browsers
skip, such as one below other rules, is a warning too.

TypeScript checks side-effect imports such as `import '../app.css'`. Fyrqo declares CSS imports in `.fyrqo/types/assets.d.ts`, which `fyrqo dev`, `fyrqo build` and `fyrqo sync` write; the starter's `tsconfig.json` already includes `.fyrqo/types`.

## Using a design system: Prismora

[Prismora](https://www.prismora.design) offers CSS classes and interactive custom elements.
Choose one starting point.

- For the default tokens, run `bun create fyrqo my-app --with prismora` or `bunx fyrqo add prismora`.
  This uses `@prismora/elements/css/theme.css` and registers no controls. Existing dependency pins stay in place.
- For your own palette, start with a plain app and run `bunx @prismora/cli init --framework fyrqo`
  from its root. Review the changes to the layout, scripts and theme. Prismora 0.13 pairs
  `@prismora/elements/css/foundation-core.css` with a complete generated theme. Edit the
  theme configuration and run `bunx prismora theme build` to regenerate the CSS.

When switching a starter to a generated theme, run `bunx fyrqo add prismora --dry-run` after
initialization. The command recognizes direct theme and foundation imports in the root layout
or `app.css`. With a theme in the layout it can drop the default import from an untouched
starter and keep the button and focus rules. Review the plan, then apply it without `--dry-run`.
For customized styles or indirect imports, keep just one palette in the files you maintain.

The starter's own rules, such as the width of `main` and the look of `button`, are in `@layer base` in `src/app.css`.
Rules outside a layer and Prismora's win over them, whatever the selector. A page that brings a whole application
frame has a `<main>` of its own, and a document takes one: put `<main>` in a layout that the page is not under,
for example `src/routes/(site)/+layout.tsx` for the others.

Prismora's elements write their HTML through [Trusted Types](/docs/security) policies: `lit-html`, from the
library they are built with, and `prismora`. With `securityHeaders({ preset: 'strict' })`, which every new
app has, the browser accepts only the policies on a list, and an element whose policy is not there does not
start. `--with prismora` and `fyrqo add prismora` put both names on the list. In an app that you set up
another way, add them to `fyrqo.config.ts`:

```ts
securityHeaders({
  preset: 'strict',
  csp: { 'trusted-types': ['fyrqo', 'lit-html', 'prismora'] },
})
```

Dev sends no such list, so only a build shows a missing name: `fyrqo build` warns with the line to add.

For a static link, import `@prismora/elements/css/components/button.css` and use the CSS class.

```tsx
<a class="pm-button" data-variant="solid" href="/docs">Get started</a>
```

If the same tag appears on several pages, [configure its registration](/docs/elements)
once with `elements: { 'pm-button': '@prismora/elements/button' }`. Fyrqo loads it where
a matching element appears. Keep the label in the markup so it displays before registration.

For a control used only inside one island, the island can own the import instead. Put the
directive at the top of a component module such as `src/components/Counter.tsx`.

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
markup with the page and attaches the handler in the browser. The server does not need the
element's code ([Import a definition in an island](/docs/elements#import-a-definition-in-an-island)).
To fill a named slot, place the island inside an element such as
`<div slot="end"><Counter client:load /></div>`.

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

## Matching a local fallback

Measure your typeface against a locally installed font and use the adjusted family after the web font.
These example percentages are specific to a font pair. Leave the option unset to emit no extra CSS.

```ts
export default defineConfig({
  css: {
    fontFallbacks: {
      'Body adjusted': { local: 'Arial', sizeAdjust: 103.5, ascentOverride: 95, descentOverride: 22, lineGapOverride: 0 },
    },
  },
})
```

```css
body { font-family: 'Body', 'Body adjusted', sans-serif }
```

The build includes one local `@font-face` per alias in the shared CSS. The browser uses the next
family in the stack if the selected local font is missing. Metrics are optional, finite,
nonnegative percentages. Inspect actual line wraps on devices that have the chosen font.
