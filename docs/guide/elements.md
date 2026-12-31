---
title: Custom elements
description: Register web components on the pages that use them, type their events and attributes and keep content readable through startup.
section: Core concepts
order: 6
---

# Custom elements

Put the label, links and other useful content inside the tag. The server sends that HTML.
Use CSS for the initial layout, including reserved dimensions. An element can upgrade in place
without replacing the text, changing the dimensions or adding a second copy of its controls.

```tsx
export function Product() {
  return <shop-price currency="EUR">€29</shop-price>
}
```

## Load definitions only where needed

```ts
import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  elements: {
    'shop-price': './src/elements/price.ts',
    'shop-notice': { load: './src/elements/notice.ts', when: 'idle' },
    'shop-toggle': { load: './src/elements/toggle.ts', when: 'load' },
  },
})
```

Each module registers its own tag with `customElements.define`. Use a module name, a path
relative to the project root, or a literal `() => import('library/feature')`. A string works
even when a config transformer rewrites import expressions. No browser module runs in the config.
Keep definition modules on the client side of the server-only boundary.

Fyrqo follows page and layout imports and looks for literal tags in project source, including
islands. It bundles definition modules separately and shares the loader between routes with the
same tags. A page with no reachable tags needs no loader. An unused registration produces a
warning. Dynamic strings, remote HTML and markup created inside a prebuilt dependency cannot be
inferred reliably. Import the registration in the island that creates such content.

For a route with conditional markup, keep the registration if an island can create the tag
after startup. Comments in JSX and unrelated route boundaries do not activate the loader.
If an island statically imports the registered module, directly or through a shared file,
the build names the affected route, tag and importing file. Use one registration strategy
per tag on that route. For a small control needed immediately, compare the static import
with the loader and its separate requests on a cold page.

Run `bunx fyrqo build --report files`. In `.fyrqo/loading.json` (or the selected service's
work folder), `elements[pattern]` lists the tags, activation modes, module URL and any
duplicate owner. `bootstrapBrotli` counts the registration entry and its static imports.
`dynamicBrotli` counts other chunks reachable through it once each. That second figure is
an upper bound. Triggering one control may only load a subset. These totals overlap the
regular script report and can include shared dependencies. Do not add them to page totals.

The default `visible` waits for the first matching element near the viewport. It uses
`app.islands.visibleMargin` and loads immediately when IntersectionObserver is unavailable.
An element without a box can never come near it: a closed dialog, menu or tooltip that the
stylesheet hides. Its definition loads when the browser is idle, or at once when the element is
shown or a button with `commandfor` or `popovertarget` opens it. The press is not lost: the
element opens as soon as it is defined.
Choose `idle` to use the island idle timeout and fallback, or `load` for controls needed on
arrival. Definitions still wait until a matching tag exists. The observer covers late additions
and disconnects when the route is removed or every tag is handled. A definition that does not
arrive is asked for once more after `app.islands.idleTimeout`. When that fails too,
`fyrqo:element-error` is dispatched on the element with the exception in `detail`. Keep the
fallback usable.

## Attributes, data and functions

What you write on a tag reaches the element in one of these ways:

| Value | In an [island](/docs/islands) | Anywhere else on a page |
| --- | --- | --- |
| Text, a number, `true` | The attribute | The attribute |
| `false`, `null`, `undefined` | No attribute | No attribute |
| An array or an object | The property: `rows={rows}` sets `rows`, `page-sizes={[10, 20]}` sets `pageSizes` | The attribute, as JSON text |
| `on:change={…}` and other handlers | An event listener | Nothing: a handler makes its component an island |

Elements built with Lit read JSON from an attribute whose property is an array or an object, so a chart or a table
gets its data on a page without an island:

```tsx title="src/routes/sales/+page.tsx"
import type { PageProps } from 'fyrqo'

export const loader = () => ({ months: ['May', 'June'], totals: [12, 19] })

export default function Sales({ data }: PageProps<'/sales'>) {
  return <shop-chart labels={data.months} values={data.totals} />
}
```

The data is then in the HTML, where every visitor can read it. Pass the fields that the element shows. A `Date`, a
`Map`, a `URL` or an object of a class of your own is not written there: pass its text, or an object with its fields.

A function on a tag is read as a value that changes, as on every element: `total={() => total.value}`. To give the
element a function, or a property that no attribute can set, such as `false` where the element's own default is `true`,
use `ref` in an island:

```tsx title="src/components/Orders.tsx"
'use island'

export function Orders() {
  return (
    <shop-table
      ref={(el) =>
        Object.assign(el, {
          loader: (page: number) => fetch(`/api/orders?page=${page}`).then((r) => r.json()),
          columnMenu: false,
        })
      }
    />
  )
}
```

## Trusted Types policies of a library

A library can write the HTML of its elements through a [Trusted Types](/docs/security) policy of its own.
Every element built with Lit does, with the policy `lit-html`. When your headers list the allowed policies,
as `securityHeaders({ preset: 'strict' })` does, the browser refuses any other, and the element does not start.
Add the name, and keep `fyrqo`, the framework's own:

```ts
securityHeaders({
  preset: 'strict',
  csp: { 'trusted-types': ['fyrqo', 'lit-html'] },
})
```

In dev the list only reports: the console names a policy that it does not allow. `fyrqo build` reads the files for the browser and warns about each policy that
your list does not allow, with the file that makes it and the line to add. It finds names written out in the
code. When a library puts a name together while it runs, the browser's console shows the refused name.
[Prismora](/docs/styling#using-a-design-system-prismora) needs `lit-html` and `prismora`, and
`fyrqo add prismora` adds both.

## Import a definition in an island

An island can import the definition itself. The browser then loads it with the island:

```tsx title="src/components/Price.tsx"
'use island'
import { signal } from 'fyrqo'
import '../elements/price'

export function Price() {
  const amount = signal(1)
  return <shop-price onClick={() => amount.value++}>{amount.value} × €29</shop-price>
}
```

The server sends the tag and has no use for the class. Code that extends `HTMLElement` cannot even load there, so the
build leaves such an import out of the server's code and keeps its style sheets. A definition that does load on a
server, as Lit's do, stays in.

- Import it without names, as above. A module you import a name from (`import { ShopPrice } from '../elements/price'`)
  runs on the server too. When it needs a browser, the build stops and names the file. Load it in
  `onMount(() => void import('../elements/price'))` instead.
- Import it in an island. The code of a page without one never reaches the browser, and neither does the element. The
  build warns about that: name the tag in `elements`.

## From page to page

With [client navigation](/docs/navigation#client-mode) an element in a layout stays when another page opens, and takes
what the server changed in its markup. Its `connectedCallback` does not run again. An element that reads the address,
to mark the current link for example, looks again after each page:

```ts title="src/elements/side-nav.ts"
class SideNav extends HTMLElement {
  connectedCallback() {
    document.addEventListener('fyrqo:navigate-end', this)
    this.handleEvent()
  }
  disconnectedCallback() {
    document.removeEventListener('fyrqo:navigate-end', this)
  }
  handleEvent() {
    for (const link of this.querySelectorAll('a'))
      link.toggleAttribute('data-current', link.pathname === location.pathname)
  }
}
customElements.define('side-nav', SideNav)
```

An element in the page itself starts again when its markup changes.

## Types and events

`fyrqo sync`, `dev` and `build` write the types of the elements of every package in your `package.json` that
declares a `customElements` manifest, to `.fyrqo/types/elements.d.ts`. Importing the element is enough:

```tsx
import '@prismora/elements/badge'

export const State = () => <pm-badge tone="succes">Active</pm-badge>
// Type '"succes"' is not assignable to … Did you mean '"success"'?
```

An attribute takes the values its manifest lists, a function or a signal that gives one of them, and nothing
(`undefined`). An attribute is text in HTML, so a number may be written as text and a list as JSON. Fyrqo reads primitive
types, unions of literals and simple arrays. `event.detail` has the type of the manifest, with names of the package's own
where the manifest says where they are imported from (`type.references` of the standard). Other names stay open, and so do
tags without a manifest. TypeScript allows extra hyphenated JSX names, so validate runtime data separately. A package
that is not in your `package.json` is typed for the tags you name in `elements`.

```tsx
export function Picker() {
  return <shop-toggle on:shop-change={(event: CustomEvent) => console.log(event.detail)} />
}
```

The compiler treats an event handler as an [island](/docs/islands) and preserves the exact
case of the event name. Use [size budgets](/docs/budgets) to review dynamic imports and shared
chunks before shipping.
