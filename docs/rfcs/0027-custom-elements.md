# RFC 0027: Custom elements: defined when a page has them, typed in JSX

- Start date: 2026-12-13
- Author(s): axxra
- Status: implemented (2026-12-22; accepted by the maintainer on 2026-12-22)
- Tracking issue:

## Summary

Fyrqo learns about the custom elements an app uses (a component library's `<pm-tabs>`, `<pm-theme-switch>`). Each
element's definition becomes its own chunk, and the island loader defines it only on a page that has its tag, when
one of them is near the screen, the way it starts islands. JSX checks each element's attributes and events from the
library's custom elements manifest. The size report shows what each element costs per page.

## Motivation

www.fyrqo.com moved onto Prismora's elements on 2026-12-13 (fyrqo/site, `docs/prismora-usage.md`). What it took:

- **No way to define an element only where it is used.** The site wrote its own behaviour island
  (`src/components/islands/Elements.tsx`): a map from tag to `import()`, an `IntersectionObserver`, and a scan again
  after every client navigation. Every app that uses a component library would write the same island, and its
  first version would load every element on every page: importing `@prismora/elements` loads 128 elements.
- **Measured cost.** Client JS per page (brotli): a docs page 15.94 → 26.32 KB, the home page 17.96 → 34.29 KB.
  Lit with Prismora's base is 7.43 KB, shared; each element adds 0.85 (copy button) to 5.60 KB (command palette).
  Lazy definition is what keeps a page without tabs from paying for tabs. The build's `clientJs` budget is one
  number for the whole site (22 → 51 KB), so it cannot say which page pays for what.
- **Untyped attributes and events.** `<pm-command empty-text="…" shortcut="">` type-checks with any attribute and
  any value (`CustomElementAttributes` is `{ [attribute: string]: unknown }`), and an event listener's `detail` is
  `unknown` (the site casts `(e as CustomEvent<{ item: CommandItem }>)`). Prismora already describes every attribute,
  property and event in `custom-elements.json`.
- **Client navigation fought the elements.** The morph made a defined element's attributes and children those the
  server sent, which stripped the roles, tab stops and states `<pm-segmented>` sets on its children. That is fixed
  separately (a patch in `dom/morph.ts`: a defined custom element is left as it is while the server sends the same
  markup, and replaced when it sends other markup); this RFC builds on it. (Since then, one in a layout stays when the
  server sends other markup, and takes what the server changed.)

## Detailed design

### 1. Definitions by tag

```ts
// fyrqo.config.ts
export default defineConfig({
  elements: {
    'pm-tabs': () => import('@prismora/elements/tabs'),
    'pm-theme-switch': { load: () => import('@prismora/elements/theme-switch'), when: 'idle' },
  },
})
```

- Each entry's `import()` is bundled as its own chunk, with the shared code in shared chunks, as islands are.
- At render time the server notes which of these tags it wrote into the page. The page carries only those, as a
  small map in the island loader's data (`{"pm-tabs": "/_fyrqo/c-….js"}`), so a page without tabs knows nothing of
  them.
- The loader defines a tag when the first element with it is within a screen of the viewport (`when: 'visible'`,
  the default), at idle (`'idle'`), or at once (`'load'`). An element in a closed popover is defined when it is
  shown. After a client navigation the loader reads the next page's map.
- Elements an island renders in the browser (not on the server) are covered by the same map: the compiler sees the
  tag in the island's JSX and adds it to the page's map wherever the island is.
- A tag in `elements` that no page ever writes is reported by `fyrqo build` (a stale entry).

### 2. Typed JSX from the manifest

`fyrqo sync` reads the `customElements` field of installed packages (the Custom Elements Manifest, which Prismora,
Shoelace and Lit libraries publish) for the tags in `elements`, and writes `.fyrqo/elements.d.ts`:

- each attribute with its type (`variant?: 'line' | 'pills'`), in the attribute's own spelling (`empty-text`);
- each event as `on:<name>` with its detail (`'on:pm-select'?: (e: CustomEvent<{ value: string; item: CommandItem }>) => void`);
- unknown attributes on a known element are a type error; unknown tags keep today's open type.

Server rendering writes attributes as it does today; `on:` handlers are only valid inside islands (as `onClick` is).

### 3. Size per element and per page

`fyrqo build`'s size report adds a table: each element's own chunk and the shared chunks, and per route the JS a
page loads when everything on it is defined. A budget can be set per page (`budgets.pageJs`), next to the
site-wide `clientJs`.

### Server rendering

Out of scope here: rendering an element's shadow root on the server (declarative shadow DOM) needs the library to
render without a browser (Prismora plans it for 0.10). Until then an element is its server-sent light DOM, which the
library's CSS draws until it is defined. A later RFC can add an optional `render(tag, attributes, children)` hook per
element.

## Cost

- Loader: the tag map and one `IntersectionObserver`, estimated +150 B brotli on pages that have elements, 0 on
  pages without. The interim island in the site is 0.64 KB.
- Build: one more chunk per element; SSR notes tags it writes (a set per render).
- `fyrqo sync`: reading the manifests of the packages in the app's `package.json`, and of those that `elements` names.

## Alternatives

- **An island per element** (`<Tabs client:visible>` wrapping `<pm-tabs>`): the element's children become island
  props, serialised into the page, and every library needs wrappers.
- **The library's standalone bundle**: one file with every element, 244 KB gzip for Prismora.
- **Importing the element in each island that renders it**: works for islands, not for server-rendered markup,
  which is most of a docs site.
- **The site's own loader island** (today's interim): every app writes it again, and it cannot know which tags a
  page has without scanning the DOM.

## Adoption

Opt-in and not breaking: apps without `elements` see no change. The site's Elements island is replaced by the
config entry. Typing is added for listed tags only.

## Unresolved questions

- Whether `elements` should also accept a whole package (`'@prismora/elements'`), reading tags and entry points from
  its manifest.
- How `when: 'interaction'` should work for an element that must handle the first click (a command palette opened
  by a shortcut): the site's search opens the palette itself after loading it.
