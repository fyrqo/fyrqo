# RFC 0006: Islands hydrate instead of rendering again

- Start date: 2026-12-10
- Author(s): axxra
- Status: accepted (the maintainer asked for this fix; it supersedes point 2 of ADR 0003)
- Tracking issue: —

> **Amended 2026-12-23:** an island that starts keeps what the server and the visitor put on the page. Its children
> have marks of their own, static text and attributes of another branch are written instead of ignored, fields keep
> what was typed or restored and tell the state, and a region that a page translation changed is repaired. A part that
> does not match is drawn on its own, and the rest of the island stays. The sections below are updated to match.

## Summary

An island adopts the HTML the server sent for it instead of rendering its component again over it. The server wraps
each dynamic child inside an island in `<!--[-->…<!--]-->`; the browser's compiled code walks the existing nodes,
claims them, and binds events, effects and refs to them. Where the HTML does not match, the island draws that part
itself. The island loader also bounds every wait, so an island always hydrates.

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

- The children of an island (`props.children`, which only the server renders) go between `<!--{-->` and `<!--}-->`,
  wherever the island places them. The browser finds its slot by them. They are not the region marks, because a
  region ends at the first `<!--]-->` beside its start. Children that show nothing reach the island as they are.
  Of others it gets the text `{}`, and its element a tag of their HTML, `data-k`, which is empty while a part of that
  is still to come. It gets a tag of all its HTML instead, in a list, if that has no such marks (the island did not
  show them, or only their text, in an attribute or a `<textarea>`), or has their text elsewhere as well.
- `fyrqo/vite` renders its root like the inside of an island, so `hydrate` works there too.
- Raw text elements (`textarea`, `title`, `style`, `script`, …) get no markers: a comment there would be text.
- A client-only page's fallback (`client:only`, `data-u`) is rendered outside the island depth: it is replaced,
  not hydrated. This also matches what the Rust renderer already did.
- A streamed Suspense region keeps the island depth it was found at (the Rust renderer already did), so a region
  inside an island streams with markers.

Fragments and arrays add no markers: their content is one region. The HTML parser makes one node of adjacent texts:
the first of them takes it in the browser, and the others get nodes of their own.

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

A module calls `compare()` if one of its templates can stand where another one does, such as the branches of a
condition. The compiler finds that out: two templates of the module have the same tag, it uses components of other
files (those of `fyrqo`, such as `<Show>`, only show what they are given), or it has no island, so its parts are for
others. Other modules do not load the code for it.

### Claiming

While an island hydrates, a module-level list is set: the server nodes that are left for the region being filled.

- **Templates are claimed when inserted, not when created.** JSX is a value: it can be created before its place
  (`const icon = <svg/>` above `return <button>{icon}</button>`), and component arguments are evaluated before the
  `insert` that places them. So while hydrating, a template call returns a function that, when the enclosing
  `insert` reaches it, takes the next node of the list and runs the bindings in the owner the JSX was created in.
  If it is first used after hydration (a `Show` that was closed), it copies the template as usual.
- **`insert` claims its region.** The region ends at its marker (or at a trailing `<!--]-->`, which then stays the
  marker) and starts after the matching `<!--[-->`. With neither (the island root) it is the whole container.
  Text values take text nodes, corrected where the text differs. `<For>`, `<Show>`, `<Suspense>`, `<ErrorBoundary>`
  and `.map()` need nothing special: their values are claimed in order like any other.
- **Checks.** A node must have the template's static structure: node types, tag names, and regions where the template
  has `<!>`. A dynamic last child has one too if it has siblings, so a region that no `insert` fills is noticed. It
  goes when the template is drawn.
- **What does not match is drawn.** A template whose node does not match is copied, as after a change of its state,
  and takes the place of that node. Nodes that nothing took go. Both are a mismatch. All other nodes stay, with their
  focus and what was typed in them.
- **Another branch.** Two branches with the same tags fit each other, so the browser can want another one than the
  server sent. After `compare()` a template counts how many of its texts and attributes are on the server's nodes,
  less those that are not, and does the same for the other templates of the page that have these tags. If another one
  has more of them, or itself less than none, the nodes get its own, and attributes that it does not have go (on a
  custom element only those that a template has: the others are what the element gave itself). In all other cases
  nothing is written: what a script, an extension or the visitor changed stays, such as a class, `<details open>` or
  the text in a `contenteditable` element. A space after the HTML of a template says that its elements without
  children show nothing. Content in one counts against it then, which tells `<td>{n}</td>` from `<td></td>`. Where
  templates of a module have the same tags, but not the same attributes with a value from the state, these are in the
  HTML with a space as their value. They count if they are there, whatever their value is.
- **Children.** They are claimed where they stand and never drawn. An island that draws the part around them takes
  their nodes along, with those that came between the marks since, also if it shows them later. If the server showed
  them and they cannot be found, the server HTML stays and the loader reports `fyrqo:island-error`. Client navigation
  keeps an island that has started and has the same inputs, and morphs its children when `data-k` is another or empty.
  Those that the island hides at that time are changed as well: it hands them out (`$$kids`).
- **Fields.** A field that differs from its own default was changed by the visitor or filled in by the browser: the
  first write of its binding is skipped, and the field sends one `input` and one `change` event once the island is
  live. A field that still has its default gets the state's value. Chrome restores fields after the page is parsed,
  and sends no event for it, so the fields of an island are looked at again until `pageshow`. This runs before a click
  or submit, and after the events that waited for the island. The code for it is in `fields()`, which only modules
  with a form field or an `input`/`change` handler call.
- **Report.** After a mismatch `hydrate()` dispatches `fyrqo:mismatch` on the island, once (`fyrqo dev` logs one
  warning naming it).
- **Fallback.** Code can throw because of the hydration itself, for example if it calls a DOM method on JSX. Then
  `hydrate()` disposes the island and renders it from scratch with `render()`. That is the old behaviour, so it is
  never worse than before, and never leaves a half-bound island. The server HTML stays until the new view is ready.

**After hydration** a page translation goes on changing the page: Chrome replaces each text by a `<font>`, Firefox
removes all comments. `insert` puts its end marker back if it is gone, and a new text goes in the place of the
`<font>`, so a value is there once and nothing throws. Nodes that others added to a region stay.

The loader calls `__fh` (`hydrate`) for islands and `__fr` (`render`) for client-only pages (`data-u`, without a value;
`data-u="1"` says that the prop `url` is a `URL`). Event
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
  server's resolved content, so that part of the island is drawn again.
