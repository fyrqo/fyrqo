# RFC 0006: Islands hydrate instead of rendering again

- Start date: 2026-12-10
- Author(s): axxra
- Status: accepted (the maintainer asked for this fix; it supersedes point 2 of ADR 0003)
- Tracking issue: —

## Summary

An island adopts the HTML the server sent for it instead of rendering its component again over it. The server wraps
each dynamic child inside an island in `<!--[-->…<!--]-->`; the browser's compiled code walks the existing nodes,
claims them, and binds events, effects and refs to them. If the HTML does not match, that island alone falls back
to the old behaviour (render from scratch). The island loader also bounds every wait, so an island always hydrates.

## Motivation

[ADR 0003](../adr/0003-islands-by-inference-and-client-render-hydration.md) chose to "hydrate" by rendering the
island on the client and replacing its server HTML, on the grounds that the swap is invisible. On a real site
(www.prismora.design, where the route page and the header are islands) it is not: about 0.9 s after load a
MutationObserver sees every server-rendered child of each island removed and new copies inserted. As a result:

- every CSS entrance (`@starting-style` transitions, CSS animations) plays twice;
- images and custom elements inside islands are rebuilt;
- focus, scroll position and selection inside an island are lost;
- any difference between server and client output makes the page jump.

The same site showed a second bug: a site-chrome island that renders nothing visible stayed un-hydrated for 30 s
in CI. Its content was a custom element hidden until defined (`display: none`), which only the island itself
defines. IntersectionObserver never reports such an element as intersecting, and `requestIdleCallback` may not
run at all on a busy machine or in a hidden tab.

## Detailed design

### Markers (both runtimes)

`hole(value)` (TS) and `Render::hole` (Rust) render a dynamic child of an element (an expression, a component, a
fragment). Inside an island (`islandDepth > 0`, `island_depth > 0`) the output goes between `<!--[-->` and
`<!--]-->`. Elsewhere the output is unchanged, so pages without islands are byte-identical to before.

- Raw text elements (`textarea`, `title`, `style`, `script`, …) get no markers: a comment there would be text.
- A client-only page's fallback (`client:only`, `data-u`) is rendered outside the island depth: it is replaced,
  not hydrated. This also matches what the Rust renderer already did.
- A streamed Suspense region keeps the island depth it was found at (the Rust renderer already did), so a region
  inside an island streams with markers.

Fragments and arrays add no markers: their content is one region, and adjacent texts merged by the HTML parser
are split again in the browser.

### Compiled code

```js
// before
(() => { const el = _tmpl$0(); const el_0 = el.childNodes[1]; _$insert(el, () => p.x, el_0); return el })()
// after
_tmpl$0((el) => { const el_0 = _$n(el, 1); _$insert(el, () => p.x, el_0) })
```

`template(html)` returns a function that takes the bindings. On the client it copies the template and runs them
on the copy, as before. `n(node, ...path)` finds a node by template child indexes. In server HTML a region counts
as one node, its `<!--]-->`, which stands where the template has its `<!>` marker. The new form is also shorter than
the old IIFE, so island chunks get smaller.

### Claiming

While an island hydrates, a module-level cursor (the next server node, and the node the current region ends
before) is set.

- **Templates are claimed when inserted, not when created.** JSX is a value: it can be created before its place
  (`const icon = <svg/>` above `return <button>{icon}</button>`), and component arguments are evaluated before the
  `insert` that places them. So while hydrating, a template call returns a function that, when the enclosing
  `insert` reaches it, claims the node at the cursor and runs the bindings in the owner the JSX was created in.
  If it is first used after hydration (a `Show` that was closed), it copies the template as usual.
- **`insert` claims its region.** The region ends at its marker (or at a trailing `<!--]-->`, which then stays the
  marker) and starts after the matching `<!--[-->`. With neither (the island root) it is the whole container.
  Text values claim text nodes: split where the parser merged adjacent texts, patched where the text differs.
  `<For>`, `<Show>`, `<Suspense>`, `<ErrorBoundary>` and `.map()` need nothing special: their values are claimed
  in order like any other.
- **Checks.** A claimed template root must have the template's static structure: node types, tag names, and
  regions where the template has `<!>`. Attributes and static text are not compared, because extensions and
  user agents (`<details open>`) change them, and dynamic attributes are set again by their bindings anyway. A
  region must end exactly at its marker.
- **Fallback.** A mismatch throws and also sets a flag, so an error boundary that catches it does not hide it.
  `hydrate()` disposes the partly hydrated island, dispatches `fyrqo:mismatch` on it (`fyrqo dev` logs one warning
  naming the island) and renders it from scratch with `render()`. That is the old behaviour, so a mismatch is never
  worse than before, and never leaves a half-bound island.

The loader calls `__fh` (`hydrate`) for islands and `__fr` (`render`) for client-only pages (`data-u`). Event
capture and replay are unchanged, and better: the replayed event now reaches the same element the user touched.

### Bounded loading

- `idle(fn)` = `requestIdleCallback(fn, { timeout })` plus `setTimeout(fn, ISLAND_IDLE_TIMEOUT)`, so it runs within
  the timeout even if idle callbacks never come. `hydrate` runs once, so the later of the two does nothing.
- `client:visible`: an observed child with no box at all (`getClientRects()` empty, e.g. `display: none`) can never
  intersect, so the island hydrates when idle instead.
- New defaults in `@fyrqo/config/defaults`: `ISLAND_VISIBLE_MARGIN` (`200px`), `ISLAND_IDLE_TIMEOUT` (2000 ms),
  `ISLAND_IDLE_FALLBACK` (200 ms, browsers without `requestIdleCallback`).

## Cost

`bun run size`, brotli:

| Bundle | Before | After |
| --- | --- | --- |
| runtime (core + dom) | 3.04 KB | 3.55 KB (budget 3.10 → 3.60 KB) |
| loader | 0.84 KB | 0.89 KB |
| others | unchanged | unchanged |

- HTML: 16 bytes per dynamic child inside islands; nothing elsewhere.
- CPU: hydration skips parsing and cloning templates, and inserting and removing the whole island subtree, so it
  costs less than the render it replaces.
- Complexity: about 120 lines in `@fyrqo/dom`, one helper in each server runtime.

## Alternatives

- **Hydration keys** (Solid's `data-hk`): per-element attributes, keyed by evaluation order. These need the server
  and client to evaluate in the same order and add an attribute to every element. Claiming on insert makes order
  irrelevant.
- **Claim at creation with a cursor** (Svelte): this works when markup isn't a value. With JSX, values created ahead
  of their place would take the wrong nodes.
- **Keep rendering, but morph** the new DOM into the old: this still runs every effect twice, and bindings would
  point at the discarded nodes.

## Adoption

Not breaking. The HTML inside islands gains comments only, which CSS selectors (`:empty` included) ignore.
While an island hydrates, a JSX value is not a DOM node until it is inserted: code that calls DOM methods on JSX
right away should use a `ref`. If such code throws, the island falls back to rendering, as before.

## Unresolved questions

- `<Await>` on a promise that is still pending in the browser renders its fallback, which doesn't match the
  server's resolved content, so that island falls back to rendering.
