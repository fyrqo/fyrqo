---
title: Islands
description: How the compiler decides which components ship JavaScript, when islands load, and how early clicks are replayed.
section: Core concepts
order: 5
---

# Islands

An island is a component that needs JavaScript in the browser. Fyrqo finds them for you. A top-level component is an island if it:

- binds an event (`onClick`, `onInput`, [`on:custom-event`](/docs/elements)) or a `ref`,
- calls a reactive helper such as `signal`, `computed`, `effect`, `onCleanup`, `onMount`, `useStore`, `resource`, `persisted`, `searchParam`, `linked`, `reactive` or `connect`,
- calls an [imported hook](#imported-hooks) that uses one of these helpers,
- shows a constant of its file with such JSX, for example the columns of a table with a button in each row, or
- contains a `'use island'` directive (or the file starts with one).

Use a top-level function or arrow for each interactive component. One that only a call makes (`memo(() => …)`) or an object (`Menu.Item`) stops the build, which names it. TypeScript `as` and `satisfies` wrappers are supported. The compiler gives anonymous JSX defaults a stable name. A client-only route with `ssr = false` still requires a named default function. For a helper that hides its state or handlers from static analysis, add `'use island'` to the component that calls it.

The server renders an island as well, for its first HTML. What belongs to the browser only, such as a timer or a [`connect()`](/docs/realtime), goes in `onMount`, which returns its clean-up.

Purely static components render to HTML on the server and ship no component JavaScript.

```tsx
export function Price(props: { amount: number }) {
  return <span>{props.amount} €</span> // static: 0 bytes
}

export function AddToCart(props: { id: string; name: string; price: number }) {
  const cart = useStore(cartStore)
  return <button onClick={() => cart.add(props)}>Add</button> // island
}
```

## Imported hooks

A hook is a function named `use` followed by a capital letter. When a component calls one it imports, Fyrqo reads that function, and what it uses in turn, to see if it needs the browser:

```ts title="src/lib/cart.ts"
import { useStore } from 'fyrqo/store'
import { cartStore } from '../stores/cart.ts'

export const useCart = () => useStore(cartStore) // a store: its callers are islands
export const useTexts = () => ({ title: 'Your cart' }) // plain: its callers stay HTML
```

It follows the import through your files, re-exports, tsconfig `paths` and packages, whether you import the hook by name, as a default or as `cart.useCart()`. `fyrqo build` lists each component that only a hook makes an island, and `fyrqo dev` names one when an edit makes it an island:

```txt
island by hook: src/components/CartCount.tsx · CartCount calls useCart(): its props are in the HTML
```

Two cases stay plain HTML, with a warning from `fyrqo build`, `fyrqo dev` and `fyrqo check`:

- **A page, a layout or another component in a route file** (`+page.tsx`, `+layout.tsx`, `+error.tsx`, `+404.tsx`, `+loading.tsx`) that calls a hook with state. An island's props are in the page's HTML, and the props of a page and a layout hold everything their loaders return. So only the file's own source makes them islands, never a function it imports.
- **A hook Fyrqo can't read**, for example from a package in CommonJS format.

If the state must follow the reader's actions, move that part into a component of its own and pass it only what it shows. Or add `'use island'` to the page: all its loader data is then sent to the browser. If the page only shows the state once, call the hook in its [loader](/docs/data-loading) and render the result.

A route file can also export a component of another file as its page or layout:

```tsx title="src/routes/account/+page.tsx"
import { type RequestContext, redirect } from 'fyrqo/server'

export function loader({ locals }: RequestContext) {
  if (!locals.user) throw redirect('/login')
  return { name: locals.user.name }
}
export { AccountPage as default } from '../../features/account.tsx'
```

`AccountPage` is a component like any other, so a hook with state makes it an island. Its props are those of the page: everything the loader returns is in the HTML. Fyrqo warns when that happens. It also warns when the page gives such a component everything in another way: `<AccountPage {...props} />`, or `export default withAuth(AccountPage)`, where `withAuth` decides what it passes on. Return only what the page shows, or move the interactive part into a smaller component. If this is meant, add `'use island'` to `AccountPage`, and the warning is gone.

Fyrqo follows no function with another name, such as `cartTotal()`, and none that the component's own file declares. It also can't see the signals that a hook takes out of a `Map` or an `import()`. A component that gets its signals in one of these ways needs `'use island'`.

## When islands load

With [client navigation](/docs/navigation), the loader starts after the island HTML and store
state arrive, even while the router is downloading. It can capture and replay an early action
without waiting for the router. Keep ordinary links and forms usable before any script runs.

The island loader ({{size:loader}}, inlined only on pages that have islands) brings each island to life according to its strategy:

| Directive | Loads |
| --- | --- |
| *(default)* `client:visible` | When what the island rendered comes within 200 px of the viewport, during idle time (an island that renders nothing, or only content without a box, such as `display: none`, loads when idle) |
| `client:idle` | As soon as the browser is idle, and within 2 s even on a busy page |
| `client:load` | Immediately (also adds a `modulepreload`, unless `app.islands.preload` is `false`) |
| `client:interaction` | On first interaction only |

```tsx
<Search client:idle />
<Chart client:visible />
<Checkout client:load />
```

The distance and the two waits are yours to set, for every island of the app:

```ts title="fyrqo.config.ts"
export default defineConfig({
  app: {
    islands: {
      visibleMargin: '50%', // start loading half a viewport ahead (default '200px'; '0px': only once in view)
      idleTimeout: 1000, // wait for an idle browser at most this long (default 2000 ms)
      idleFallback: 100, // the wait in a browser without requestIdleCallback (default 200 ms)
    },
  },
})
```

The build writes the values into the loader, so they cost no bytes and no lookup in the browser.

A page (`+page.tsx`, `+error.tsx`, `+404.tsx`) that is itself an island is the page's content, on screen from the start: it loads as `client:load`.

Pointing, focusing or touching an island starts loading it early. While the module loads, typing,
focus traversal and links keep their native behavior. The loader queues key presses, input changes,
button clicks and form submissions for the mounted handlers. What was typed or chosen comes first, as one
event for each field. A replayed key cannot cancel an earlier
browser action. Use `client:load` for shortcuts that must intercept the first key immediately.

**While a press waits for the code**, the island has `aria-busy="true"`. Style it, so that a visitor on a
slow connection sees that the press counts:

```css
fyrqo-island[aria-busy] button { opacity: 0.6; cursor: progress }
```

If the code can't be loaded, or has not come after 5 seconds, the browser sends the form that the press was
meant for by itself, as it does without JavaScript. The form needs `method="post"` or an `action` with a path
for that, such as `/search`, so give one to every form that matters. A press on any other button goes on
waiting, and so does a form with `action="#"`, which only a script can send.

However often a visitor presses the button meanwhile, the form is sent once. A button that sends no form counts
each press. So give `type="button"` to a button like that inside a form.

**An early click goes only to what was pressed.** Mounting can change an island: a saved cart or a newer
list puts other texts into its buttons, or other buttons in their place. The click is repeated on the
element with the same `id`, `name` and label, in the same row of a list. When that element is gone, or
when two could be meant, nothing is pressed. A number in a label may change, as in `Cart (2)`.

**Custom elements** with fields of their own, such as those of a design system, show at once what is
typed in them. A press inside one waits for the island, like a press on the island's own buttons.

### Tune loading for a whole application

Keep immediately required state in a small `client:load` component near the shared layout. A
visible component in the footer can wait until someone scrolls. Use `client:idle` for background
work that should run even if the visitor never scrolls. A saved preference can restore a label
without importing the selected provider.

- Set `app.islands.visibleMargin` to one to four pixel or percentage values, such as `'0px 0px 100px'`. Idle delays and prop warning sizes must be nonnegative.
- Document navigation is the default. For client routing without speculative requests use `app.navigation: { mode: 'client', prefetch: 'none' }`. Island preload hints are independent.
- Import section styles from a nested layout and use [`css: { split: 'layout' }`](/docs/styling#reusing-layout-styles) to reuse them across pages with different CSS.
- The nonnegative JavaScript budget covers the entire emitted graph, including lazy chunks. The CSS budget covers the shared sheet plus the largest route sheet. Raising a budget changes the check without reducing traffic.
- Island loading is independent of portability. Set `portable: true` on the TypeScript runtime to check server code for Rust compatibility. A Rust build lists the code that it can't compile and that stays JavaScript.

Compare [build reports](/docs/cli#build-reports) with cold visits and deep links. A version upgrade
preserves your explicit directives. Test with a saved preference as well as a fresh session.

### Preload shared static imports

Use [the files report](/docs/cli#build-reports) to find a shared dependency that arrives late
on cold loads. Give a production build a per-document limit in **uncompressed JavaScript bytes**.
The default is zero, which adds no hints or manifest data.

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  app: { islands: { preload: true, sharedPreloadBytes: 8192 } },
})
```

A chunk qualifies once two distinct entry modules on this page statically import it, directly
or transitively. Only `client:load` islands and the enabled client router count. Multiple
instances of one island count once. Dynamic imports, idle, visible and interaction-only paths
do not promote files. A streamed page uses only the islands known when its head is sent.

The TypeScript and Rust renderers consider the islands in document order, then the router.
They skip a shared chunk if it exceeds the remaining limit and try the next one. Existing
island and catalog hints stay outside this extra allowance. With `preload: false`, both kinds
of hints are off. With `securityHeaders({ sri: true })`, each extra link carries integrity data.

Check a throttled visit before and after enabling hints. Earlier module requests can compete
with a hero image. Compare the request chain, LCP and first interaction on the routes you serve.

### Load only after activation

`client:interaction` starts warming an island on hover, focus or touch start. Use it when that head start is useful. For a costly dialog or editor, keep a small launcher ready and import the feature only from a native button's click handler. A tap, Enter and Space all activate a button. Hover, focus, a cancelled touch and reading a saved preference never call the handler.

Share one instance of this model across the launchers in an island. The current request owns the right to show the dialog. Cancelling invalidates it without interrupting the browser's module fetch.

```tsx title="src/components/Tools.tsx"
import { onCleanup, signal } from 'fyrqo'

export function Tools() {
  const status = signal('Ready')
  let request = 0
  let pending: Promise<typeof import('./editor.ts')> | undefined
  function cancel() {
    request++
    status.value = 'Ready'
  }
  onCleanup(cancel)
  async function open() {
    const mine = ++request
    status.value = 'Loading'
    try {
      pending ??= import('./editor.ts')
      const editor = await pending
      if (mine !== request) return
      status.value = 'Ready'
      editor.show()
    } catch {
      pending = undefined
      if (mine === request) status.value = 'Try again'
    }
  }
  return <section>
    <button type="button" onClick={open}>Edit</button>
    <button type="button" onClick={open}>Edit selection</button>
    <button type="button" onClick={cancel}>Cancel loading</button>
    <output>{status.value}</output>
  </section>
}
```

Render `<Tools client:load />` on the page. In `editor.ts`, export `show()` and open a labelled dialog with a close button. If exporting needs a large library, put `await import('./format.ts')` inside the Export handler. A static import from the launcher or another eager module would bring that code forward. Keep DOM and request state scoped to the mounted UI. For launchers in separate islands, share the open intent through a [store](/docs/state-management) and let one mounted host own the import and cancellation.


## Observe an island before it mounts

Enable `app.islands.lifecycle` to drive a progress indicator or recovery message outside an
island. The default loader omits this code. The option changes neither the loading strategy nor
the server HTML.

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'

export default defineConfig({ app: { islands: { lifecycle: true } } })
```

Each `<fyrqo-island>` writes `data-fyrqo-state` before dispatching `fyrqo:island-state`.
This bubbling, non-cancelable event carries only `{ state }`. Its typed state comes from
`import type { IslandState } from 'fyrqo'`. A listener on a parent can distinguish nested
islands by `event.target`.

| State | What happened |
| --- | --- |
| `waiting` | The host connected, including an immediate `client:load` host. |
| `loading` | One import has started for this host, including its locale when present. |
| `ready` | Hydration or a client-only render finished. Queued actions replay next. |
| `error` | Import, props parsing or mounting failed. Native controls work again. |

```ts title="Client module"
document.addEventListener('fyrqo:island-state', (event) => {
  const host = event.target
  if (!(host instanceof HTMLElement)) return
  host.classList.toggle('is-loading', event.detail.state === 'loading')
})
```

An observer installed after the event can read `host.dataset.fyrqoState`. Use
`fyrqo-island[data-fyrqo-state="loading"]` in CSS to show a nearby indicator. Keep the
server content accessible for slow networks and visitors without JavaScript. The existing
[`fyrqo:island-error` event](/docs/error-handling) still carries the original error.
A failed connection never retries automatically, except once while the browser sends a form
that waited for it. Moving a host in the same turn keeps its state. Removing it clears the
snapshot and cancels pending work for that connection. Reconnecting starts at `waiting`.

## Hydration

An island **hydrates**: its code adopts the HTML the server sent instead of rendering it again. Event handlers, effects and refs attach to the nodes already on the page, so nothing is removed or rebuilt. CSS entrance animations and `@starting-style` transitions play once, images and custom elements inside stay as they are, and focus, scroll position and text selection survive.

The code of an island and the start of each island are tasks of their own for the browser. It can answer a click or draw a frame between two of them, so a page with several small islands reacts sooner than one with a single island around all of them.

To make that possible, the server wraps each dynamic child inside an island in a pair of comments, `<!--[-->…<!--]-->`, and the [children](#static-children) of the island in `<!--{-->…<!--}-->`. Static pages and the static parts of a page carry none.

The page can differ from what the island renders. Then this happens:

| What differs when the island starts | What you see |
| --- | --- |
| A value or a branch of a condition: a clock, a saved setting | The island's own. If the other branch has the same tags, the elements stay and get its texts and attributes |
| Something a script, an extension or the visitor changed in the fixed parts: a class, an attribute, `<details open>`, text in a `contenteditable` element | It stays, if the server sent the branch that the island wants |
| A form field: the visitor changed it, or the browser filled it in again | It stays, and [the island is told](#form-fields) |
| The elements: one is missing, one was added, or the tag is another | The island draws that part again. The rest stays, with its focus and what was typed. `fyrqo dev` logs a warning naming the island |

A [client-only page](/docs/rendering) (`export const ssr = false`) is always rendered in the browser: its server HTML is only the loading state.

When a visitor lets the browser translate the page, islands go on working: each value shows once, and the browser translates new values too.

JSX inside an island is placed when it is inserted. While an island hydrates, a JSX value is not a DOM node yet: don't call DOM methods on it directly (`(<div />).append(…)`); use a `ref` instead. If the code of an island throws because of that, the island is rendered from scratch, as if it had no server HTML.

### Form fields

A visitor can type before the code of the island has arrived. And a browser fills in a form again after Back or a reload. A field that no longer has the value the server sent keeps what is in it. Once the island is live, that field sends one `input` and one `change` event, as if the visitor changed it at that moment, so your handlers put the text into the state. A field that nobody changed shows the state, for example a saved draft.

If a change does more than set state, such as a `<select>` that opens another page, tell the browser not to fill it in. Otherwise Back opens that page again:

```tsx
<form autocomplete="off">
  <select onChange={(e) => location.assign(e.currentTarget.value)}>…</select>
</form>
```

All browsers read `autocomplete="off"` on the form. On the `<select>` itself Safari ignores it.

An island stands in an element of its own (`<fyrqo-island>`), and HTML allows none between the parts of a table: a
browser moves an island that is a `<tr>` or a `<td>` out of the table, and it stays dead. Make the whole table the
island, with its rows as components inside. The same goes for an `<option>` and its `<select>`. `fyrqo dev` warns of it.

## Props

Island props are serialized to JSON in the HTML, so they must be JSON values, and anyone can read them: pass only what the island needs, never secrets (props over 16 KB get a warning in dev; [Server and browser code](/docs/server-and-browser-code) lists everything the browser receives). The `url` of a page or a layout is a `URL` in the browser too, and so is the one you pass on as a prop with that name, `<Nav url={url} />`. In a prop with another name it arrives as its address in text. A `Date` arrives as a string, and a promise, a `Map` or a `Set` as `{}`, also inside an object or a list: pass `date.toISOString()` and `[...set]`. Functions are dropped, functions nested in objects included (`data.item.format`): pass data such as an id, and import the function in the island. `fyrqo dev` warns of each of these. For shared state between islands, use a [store](/docs/state-management) instead of passing callbacks.

## Static children

Place server-rendered content in an island with `{props.children}`. The server writes it once.
Hydration keeps the existing nodes, including form values and focus. Only a short tag of the
children travels with the island, so client navigation can tell whether they changed.

```tsx
'use island'
import type { ParentProps } from 'fyrqo'

export function Disclosure(props: ParentProps<{ label: string }>) {
  return <details><summary>{props.label}</summary>{props.children}</details>
}
```

Render the slot once, in its own JSX expression, anywhere in the island: alone, in a fragment
or between other elements. A `<Show>` can take it away and bring it back. The server has to
render it though: a panel that is closed in the server HTML has no children to show later. Use
`hidden` or a native control there.

`props.children ? … : …` tells whether there are children: `{show && <p />}` counts as none while
`show` is false.

For the island this is static markup. A component among the children that needs the browser
becomes an island of its own. A render callback or a client-only page needs its own data and
browser component instead.

**From page to page.** [Client navigation](/docs/navigation#client-mode) keeps an island whose props
are the same, with its state, and puts the children of the new page in it. They change as the rest
of the page does: what was typed in a field among them, the focus and the scroll positions stay
where the server sends the same. So an app shell can be an island that a layout renders around
the page, `<Shell client:load>{props.children}</Shell>`: its menu stays open from page to page. A
panel that the visitor closed stays closed, and opens with the children of the page that is open.
Children that the server sends as before are not touched. What to know:

- **An island with the same props stays the same island on the page of another record.** A count,
  the chosen tab or the selected rows of the record before are still there. Pass the record as a
  prop to start it again for each one, such as `<Gallery product={product.id}>`.
- The island is not told. Code that looked for elements among its children when it started has to
  look again when it needs them.
- A `+layout.tsx` that is an island itself starts again on every page, since the address is one of
  its props. Move its state into a component around the page, like `<Shell>`.
- An island that shows its children twice, or a text among them in an attribute too, such as
  `title={props.children}`, starts again when they change.

An island that draws the part around its children again takes their nodes along. If it
can't find them, the server HTML stays as it is, and the island reports
[`fyrqo:island-error`](/docs/error-handling). This happens when something removed the comments
around them before the island started. Firefox does so when it translates a page.

## Behaviour islands

An island can render nothing and only add behaviour to static HTML around it. This site's copy buttons work that way: the code blocks are static HTML, and one tiny island wires every copy button:

```tsx
'use island'
import { onMount } from 'fyrqo'

export function CopyButtons() {
  onMount(() => {
    const onClick = (e: Event) => { /* find [data-copy], copy the code */ }
    document.addEventListener('click', onClick)
    return () => document.removeEventListener('click', onClick)
  })
  return null
}
```
