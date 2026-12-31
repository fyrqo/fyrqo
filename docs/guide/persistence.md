---
title: Persistence & sync
description: Persist stores to localStorage, sessionStorage or IndexedDB with versioned migrations, and keep every open tab in sync.
section: State
order: 2
---

# Persistence & sync

Persistence is **off unless you ask for it**. A store without `persist` lives only in memory, and nothing is written to the visitor's browser. You choose, per store:

- **whether** to save at all (`persist`), and **when** it's allowed (`enabled`, for cookie consent)
- **where** (`storage`: local, session, IndexedDB, memory, or your own driver)
- **what** (`pick` / `omit` fields)
- **how** (`key`, `version` + `migrate`, `sync` across tabs, `debounce`)

Add `persist` to a store and it survives reloads:

```ts
export const prefsStore = defineStore(
  'prefs',
  () => ({ mode: signal<'light' | 'dark' | 'system'>('system'), fontSize: signal(16) }),
  { persist: true }, // localStorage, key "fyrqo:prefs", synced across tabs
)
```

## Options

```ts
export const cartStore = defineStore('cart', setup, {
  persist: {
    storage: 'indexeddb',     // 'local' (default) | 'session' | 'indexeddb' | 'memory' | custom driver
    key: 'shop:cart',         // default `fyrqo:<id>`
    version: 2,               // stored with the data
    migrate: (data, from) => (from < 2 ? { ...data, draft: '' } : data),
    pick: ['items', 'draft'], // or omit: ['draft']
    sync: true,               // other tabs update live (defaults off for session storage)
    debounce: 150,            // coalesce bursts of writes (ms)
    enabled: () => consent.value.preferences, // only save with consent (default true)
  },
})
```

| Storage | Best for |
| --- | --- |
| `local` | Small preferences. Synchronous, so the data is there before the first paint after hydration |
| `session` | Per-tab state that survives reloads. Set `sync: true` to share live changes across tabs explicitly. |
| `indexeddb` | Larger data (carts, drafts, offline caches). Async: wait for `$ready` or check `$hydrated` |
| `memory` | Tests and SSR |

If storage is unavailable (private mode, quota exceeded, blocked cookies), Fyrqo falls back to memory and keeps working. Storage errors never throw into your components.

Pending debounced writes flush when the page hides or the document becomes hidden. Local and session storage can finish synchronously. IndexedDB reports success only after a transaction commits, reopens a closed connection on the next operation and may still be interrupted by a browser shutdown.

**Back and forward.** A browser may keep a page and show it again as it was left. Its stores then read their saved copies again, with every storage and whatever `sync` says: a wizard that goes back a step keeps what the visitor typed on the next one.

## Which fields are saved

By default every **writable signal** the store returns is saved. Computed values, functions and plain values never are. Narrow it down with `pick` (only these) or `omit` (all but these):

```ts
defineStore('editor', () => ({
  text: signal(''),
  fontSize: signal(16),
  selection: signal<Range | null>(null), // not worth saving
  wordCount: computed(() => /* ... */ 0), // never saved: derived
}), { persist: { omit: ['selection'] } })
```

Data loaded from storage is filtered the same way, so an old or tampered entry can't set fields you didn't list.

A change is a new value. An array or object changed in place is not saved or sent to other tabs, not even with [`equals: false`](/docs/signals#when-a-value-counts-as-changed). Write a copy (`tags.value = [...tags.value, 'new']`), or keep it in [`reactive`](/docs/signals#reactive-write-it-as-plain-javascript).

## Consent

Laws like the GDPR and ePrivacy may require consent before you store non-essential data on a visitor's device. Pass `enabled` (a boolean, or a function that's re-checked whenever the signals it reads change):

```ts
import { signal } from 'fyrqo'
import { defineStore, persisted } from 'fyrqo/store'

// The consent choice itself is essential, so it may be saved.
export const consent = persisted('consent', { preferences: false })

export const prefsStore = defineStore('prefs', () => ({ fontSize: signal(16) }), {
  persist: { enabled: () => consent.value.preferences },
})
```

- While `enabled` is false, **nothing is read or written**: the store works in memory only. A store that starts with it false leaves a copy saved earlier alone, even when its fields change.
- When it turns true, data saved earlier (if any) is **restored first**, then changes are saved. A field changed while it was false keeps its new value; the others take the saved one.
- When it turns false again, the saved copy is **removed**: only that switch removes it, once.

## Loading state

IndexedDB is asynchronous. Use `$hydrated` to avoid flashing an empty state:

```tsx
const cart = useStore(cartStore)
return (
  <Show when={cart.$hydrated.value} fallback={<p class="skeleton">Loading cart…</p>}>
    <CartList items={cart.items.value} />
  </Show>
)
```

The server can't read a visitor's copy, so for such a store `$hydrated` is `false` there and the page arrives with the
fallback. That goes for a [driver of your own](#custom-drivers) too, which may be asynchronous.

A field changed before the read arrives is kept: when the saved copy comes in, the fields edited meanwhile keep their new value, the others take the saved one, and the result is saved. Nothing is written before the read has arrived, so an early edit can't replace the saved copy with defaults.

## Cross-tab sync

With `sync` (on by default), every write tells the other tabs which fields changed, over a `BroadcastChannel` named after the storage key. Other tabs apply them in one batch and **don't send them back**, so there are no loops. Turn it off with `sync: false`.

Two tabs can change the store at the same moment (inside one `debounce` delay, for instance):

- **Different fields**: both changes are kept, in both tabs and in storage. A tab only sends the fields it changed, so it can't undo a change to a field it never touched.
- **The same field**: the later write wins, and it is the same one in every tab and in storage, whatever order the tabs hear of the two changes in.

Every message carries the store's `version`, and a tab takes only messages of its own. During a deploy, a tab of the previous release (a store that keeps dollars, `version: 1`) and one of the next (cents, `version: 2`) ignore each other's changes, before any field moves: a partial message can't go through `migrate`, which upgrades a whole saved copy. Each keeps its own values until it is reloaded; the saved copy is the one written last, and `migrate` upgrades it when a newer tab loads it. A tab of an earlier Fyrqo, whose messages carry no version, is ignored too. Bump `version` whenever the shape of a field changes, and when two versions must not replace each other's saved copy at all, give the new one its own `key` and import the old copy explicitly.

What arrives from another tab, from the server or from the saved copy is never taken for an edit of this tab: it isn't saved or sent again, and [`$undo()`](/docs/state-management#undo-and-redo-history) leaves it alone.

Try it: open the [cart example](/playground#example=cart) in two tabs and add something to the cart.

## Migrations

Persisted data is stored as `{ v: version, d: data }`. When the stored version is lower than the store's, `migrate(data, fromVersion)` runs before the data is applied, and the upgraded data is saved again on the next write. Fields that are no longer signals are ignored.

## Custom drivers

Any `{ get, set, remove }` object works, sync or async:

```ts
import { signal } from 'fyrqo'
import { defineStore, type StorageDriver } from 'fyrqo/store'

async function kv(key: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(`/api/kv/${key}`, init)
  // A failure rejects: the store reports it, and doesn't take it for "nothing saved".
  if (!res.ok && res.status !== 404) throw new Error(`kv ${key}: HTTP ${res.status}`)
  return res
}

const remote: StorageDriver = {
  get: async (key) => {
    const res = await kv(key)
    return res.status === 404 ? undefined : res.json()
  },
  // `keepalive`: the request goes on when the visitor leaves the page. Browsers allow 64 KB for these.
  set: async (key, value) =>
    void (await kv(key, { method: 'PUT', body: JSON.stringify(value), keepalive: true })),
  remove: async (key) => void (await kv(key, { method: 'DELETE', keepalive: true })),
}

export const settingsStore = defineStore('settings', () => ({ email: signal('') }), {
  // `debounce`: one request once the visitor stops typing, not one for each key.
  persist: { storage: remote, debounce: 300 },
})
```

**A slow driver** gets one write at a time. What changes meanwhile waits, and the next write holds the store as it is then: twenty changes during a write are one more write, with the last state. When the visitor leaves or hides the page, that write starts at once; if the page lives on, its state is written once more after the others, since any of them can arrive last. A write that never ends holds up the next ones until then, so give a driver that uses the network a time limit: `fetch(url, { signal: AbortSignal.timeout(10_000) })`.

When a driver fails, by throwing or with a promise that rejects, the store keeps working in memory and reports the error to the page's `error` event (`reportError`, where an error tracker sees it), never as an unhandled rejection:

- **Expiry:** `maxAge` (ms) drops a saved copy older than that, counted from when it was written: for drafts and caches. A copy written "in the future" (the clock moved back) counts as expired, and so does one saved before write times were kept.
- **What is saved** is the store's fields in the [serialized form](/docs/state-management#server-browser-handoff): a `Date`, `Map` or `Set` field comes back as one. A field that can't be saved (a function) is reported through the page's `error` event, naming the store and the field. Copies saved by an earlier Fyrqo, in plain JSON, still read.
- **A failed read** leaves the store at its defaults (and `$ready` resolves). Nothing is written over the copy it could not read: the next change reads again first, and once a read works, the changes made meanwhile are merged with the saved copy and saved.
- **A failed write or removal** leaves the value on screen. The next change writes again, with every field, the one whose write failed included. A failed write doesn't hold back the next.

Return the driver's promise (not `void fetch(...)`) so a failure is seen and writes keep their order.

## One-off values: `persisted`

For a single value, skip the store:

```ts
import { persisted } from 'fyrqo/store'

const dismissed = persisted('banner-dismissed', false)
dismissed.value = true // saved and synced

// Same options as a store's `persist` (except key/pick/omit):
const draft = persisted('draft', '', { storage: 'session', debounce: 300 })
```

## Reader preferences: `preference`

A setting that changes how every page looks (text size, density, reduced motion) has to be right in the first HTML, or the page flashes the default before switching. `preference()` declares one:

```ts
// src/prefs.ts
import { preference } from 'fyrqo/store'

export const textSize = preference('textSize', { values: ['normal', 'large'], default: 'normal' })
```

```css
html[data-text-size='large'] { font-size: 1.25rem; }
```

```tsx
import { textSize } from '../prefs.ts'

export function TextSize() {
  return (
    <button aria-pressed={textSize.value === 'large'}
      onClick={() => (textSize.value = textSize.value === 'large' ? 'normal' : 'large')}>
      Larger text
    </button>
  )
}
```

- **The server renders it.** The value is kept in one small cookie (`fyrqo-prefs`, set only when the reader changes something), which the server reads: `<html data-text-size="large">` is in the first byte of the page, on both runtimes. Only the declared values are accepted; anything else is the default.
- **Prerendered pages** get a tiny head script that sets the attributes from `localStorage` before the first paint (see [before the first paint](#before-the-first-paint) for state of your own).
- **Every open tab** follows a change at once.
- **The build finds it** by loading the module that declares it, also when nothing but an event handler uses it. Declare it in a module that loads without a browser, such as `src/prefs.ts`; the build warns about one it cannot load.
- `attribute` names the `<html>` attribute (default `data-` and the name in kebab case). `preferences.cookie` and `preferences.maxAge` in the config rename the cookie and set how long it is kept; `preferences.storageKey` renames the `localStorage` key (`fyrqo-prefs`), which two apps on one origin each need their own of.

The [language](/docs/i18n) works the same way. Fyrqo defines no colour theme preference of its own: a UI library declares its settings with `preference()`.

## Before the first paint

Whatever a page shows from state only the browser has (a saved store, a media query, a cookie the server never sees) flashes: the HTML draws the default, then the right state arrives once JavaScript runs. Two tools put that state on the page before the first frame, on prerendered and server-rendered pages alike.

**A persisted store's fields, with no code:** `persist.reflect` names the fields to mirror onto `<html>`.

```ts
export const prefs = defineStore('prefs', () => ({ mode: signal<'light' | 'dark' | 'system'>('system'), width: signal(240) }), {
  persist: {
    reflect: {
      mode: { attribute: 'data-mode', omit: ['system'] }, // `system` leaves it off: CSS follows the device
      width: { property: '--sidebar-width' },
    },
  },
})
```

```css
html[data-mode='dark'] { color-scheme: dark; }
aside { inline-size: calc(var(--sidebar-width, 240) * 1px); }
```

The build writes a small script that reads the saved copy and sets them, and the store keeps them in step after. A property gets the value as text: a number has no unit, so the style adds it. `true` is an empty attribute, `false`, `null` and an omitted value remove it. Only `local` and `session` storage can be read before the paint; any other is a build error.

**Anything else:** a before-paint module, listed in the config.

```ts
// src/before-paint.ts
import { beforePaint, media, ready, root, store } from 'fyrqo/before-paint'

export default beforePaint(() => {
  const mode = store('prefs')?.mode
  root().dataset.mode = mode === 'light' || mode === 'dark' ? mode : media('(prefers-color-scheme: dark)') ? 'dark' : 'light'
  // Once the document is parsed, before islands start: mark the saved choice in static markup.
  ready(() => {
    for (const b of document.querySelectorAll('[data-mode-option]'))
      b.setAttribute('aria-pressed', String(b.getAttribute('data-mode-option') === (mode ?? 'system')))
  })
})
```

```ts
// fyrqo.config.ts
export default defineConfig({ app: { beforePaint: ['./src/before-paint.ts', 'some-ui-library/before-paint'] } })
```

- The build bundles each module into one minified inline script with nothing left to load, after Fyrqo's own preference and locale scripts (so a module can read their attributes) and before any stylesheet, on every page both runtimes serve.
- These scripts block rendering: one over 4096 bytes once minified fails the build (`app.beforePaintMaxBytes` changes it), and so does an `import()` left to load. Each helper is its own export, so a script carries only the ones it uses: one that sets an attribute from a media query is a few dozen bytes, and `store()` brings the reader of typed saved data, about 2 KB minified (under 1 KB compressed with the page).
- An exception skips only that script, and development shows it in the console.
- [Content Security Policy](/docs/security) hashes cover them, and with nonces each tag gets the request's nonce.
- A module runs once per page load. After a [client navigation](/docs/navigation) the `<html>` attributes stay; a module that must run again listens to `fyrqo:navigate-end`.
- `set(name, value)` hands a value to the page's runtime: `bootValue(name)` from `fyrqo/store` reads it, so a store's `setup` can start from it and its island renders it the first time.

For anything visible before islands start (a pressed state, an open panel, a layout), use an `<html>` attribute and CSS: JavaScript state can't be in a prerendered file.

### Whose state a store starts from: `persist.source`

A persisted store applies the server's snapshot, then its saved copy, so the device wins. That's right for a theme or a draft, and wrong for a cart or a profile kept in the database: the copy from the last visit would cover what the server just rendered. `persist.source` says who owns it:

| `source` | The browser starts from | For |
| --- | --- | --- |
| `'storage'` (default) | The saved copy, else the server's snapshot | Theme, layout, dismissed banners, unsent drafts |
| `'server'` | The server's snapshot when the page has one, which replaces the saved copy; without one (a prerendered page that puts nothing into the store, offline) the saved copy | Cart, profile, anything in the database |
| `(server, saved) => data` | What it returns, given both (`undefined` when one is missing); what it returns is saved | Newest-wins across devices, a guest cart merged into a signed-in one |

In development, when the saved copy changes fields the server rendered, the console names the store and the fields: islands showing them change after they start.

With [client navigation](/docs/navigation#stores-and-data-of-the-next-page) the same holds for each page that opens while the store is in use. When the server says something new, a field that the device has otherwise stays with `'storage'`, takes it with `'server'`, and a function is asked again, with the store's state in place of the saved copy.

<!-- api:start fyrqo/before-paint: beforePaint, store, SavedStore, reflect, ReflectTarget, ready, set (generated by scripts/gen-api-docs.ts) -->

### `beforePaint`

A before-paint module's default export: `export default beforePaint(() => { … })`. The build runs it in `<head>`;
an exception skips only this script (and is shown in development).

```ts
function beforePaint(fn: () => void): () => void
```

### `store`

The saved data of `defineStore(id, …, { persist })`, or `null`: none, unreadable, expired or of another version.
Pass the store's `persist` options that differ from the defaults.

```ts
function store(id: string, options?: SavedStore): Record<string, unknown> | null
```

### `SavedStore`

Where a persisted store is saved, as its `persist` options say.

| Member | Type | What it is |
| --- | --- | --- |
| `storage?` | `'local' \| 'session'` | `persist.storage`: `'local'` (default) or `'session'`; asynchronous storage can't be read before the paint. |
| `key?` | `string` | `persist.key`. Default `fyrqo:<id>`. |
| `version?` | `number` | `persist.version`: a copy of another version is ignored. |
| `maxAge?` | `number` | `persist.maxAge`: an older copy is ignored. |

### `reflect`

Puts `value` on `el` as `persist.reflect` does: `true` is an empty attribute; `null`, `undefined`, `false` and an
omitted value remove it. A property gets the value as text.

```ts
function reflect(el: HTMLElement, to: ReflectTarget, value: unknown): void
```

### `ReflectTarget`

Where `reflect` puts a value: an attribute (`'data-mode'`, or `{ attribute, omit }` with values that leave it off)
or a CSS custom property (`{ property: '--sidebar-width' }`).

```ts
type ReflectTarget = string | {
    attribute: string;
    omit?: readonly unknown[];
} | {
    property: string;
}
```

### `ready`

Runs `fn` once the document is parsed, before islands start (deferred and module scripts run after this). Once
per page load: after a client navigation, listen to `fyrqo:navigate-end` to run again.

```ts
function ready(fn: () => void): void
```

### `set`

Hands a JSON value to the page's runtime: `bootValue(name)` from `fyrqo/store` reads it.

```ts
function set(name: string, value: unknown): void
```

<!-- api:end -->

## URL state: `searchParam`

A string signal mirrored to the query string, for filters, tabs and search boxes that should survive a refresh and be shareable:

```ts
import { searchParam } from 'fyrqo/store'

const filter = searchParam('filter', 'all') // ?filter=done
```

It updates with `history.replaceState`, and follows back/forward navigation and [client navigation](/docs/navigation): an island that stays mounted while a link changes the query (from `?filter=due` to `?filter=paid`) shows the new value once the navigation has ended. A navigation that is refused or overtaken changes nothing, and after a redirect it reads the URL the navigation ended at. Its listeners go when the island is disposed.

Browsers allow a page some hundred changes of its address in ten seconds. `searchParam` keeps to that: bound to a slider, the address follows at once at first, then five times a second, and ends at the last value. The signal itself always has the value you set.

The signal is text, also for `?page=2`, and holds what the visitor wrote, such as `?page=abc`. The server can read the same
parameter with a schema, in the page's [`search`](/docs/routing#search-params). In an island, turn the text into what you
need before you send it to an API that checks it:

```ts
import { computed } from 'fyrqo'
import { searchParam } from 'fyrqo/store'

const page = searchParam('page', '1')
const number = computed(() => Math.max(1, Math.trunc(Number(page.value)) || 1)) // 1 for `abc`
```

## Async data: `resource`

```ts
import { resource } from 'fyrqo/store'

const getReleases = async (): Promise<string[]> => {
  const answer = await fetch('/api/releases')
  if (!answer.ok) throw new Error(`HTTP ${answer.status}`) // goes to `releases.error`: `fetch` itself takes a 500
  return answer.json()
}
const releases = resource(getReleases, {
  cacheKey: 'releases', // show the last result instantly, then revalidate
})

releases.data.value      // T | undefined
releases.status.value    // 'idle' | 'loading' | 'refreshing' | 'success' | 'error'
releases.loading.value   // true while a fetch runs (loading or refreshing)
releases.error.value     // what the last fetch threw
releases.updatedAt.value // when data last arrived (Date.now()), 0 before
await releases.refetch()
```

In the browser a resource fetches at once. The server fetches nothing: load server data with a route
[`loader`](/docs/data-loading), and pass it as `initial`. The page then arrives with it. Without `initial`, a resource is
`loading` on the server too, so the page arrives with your placeholder.

### From a source

Give a source first, and the fetcher gets its value and an `AbortSignal`:

```ts
const id = signal(42)
const getProduct = async (id: number, { signal }: { signal: AbortSignal }) => {
  const answer = await fetch(`/api/products/${id}`, { signal })
  if (!answer.ok) throw new Error(`HTTP ${answer.status}`) // goes to `product.error`
  return answer.json()
}
const product = resource(
  () => (id.value ? id.value : null), // tracked; null, false or undefined: nothing to fetch ('idle')
  getProduct,
  { keepPrevious: true }, // keep showing the last product while the next one loads
)
```

When the source's value changes, the old request is aborted and its answer dropped, and the new one is fetched.
A resource whose island goes away mid-fetch aborts it too, and writes nothing after.

### One request for every reader: `key`

Resources with the same `key` share one entry: its data, its state and the request in flight. Two islands that
show the same product make one request:

```ts
resource(() => id.value, getProduct, {
  key: (id) => ['product', id],
  staleTime: 30_000, // fresh for 30 s: no request on use, focus or reconnect until then
})
```

Keys are arrays (or a string). Objects in them match whatever the order of their fields. A stale entry is shown
while it is fetched again (`refreshing`); a fresh one is not fetched. `initial` with a `staleTime` counts as fresh,
so a page that has the data from its loader makes no request on start. With client navigation, the `initial` of a page
that came later than the entry takes its place: a price that changed on the server is the new one on the next page.

The cache is bounded: an entry nothing uses is freed after `gcTime` (default 5 minutes), and past `maxEntries`
unused entries (default 100) the least recently used goes first.

Results under one key must be of one type: they are one data set.

### Retries and refetching

```ts
resource(() => id.value, getProduct, {
  retry: { count: 3, delay: (attempt) => 2 ** attempt * 250 }, // or retry: 3
  refetchOn: { focus: true, reconnect: true, interval: 60_000 },
})
```

Retries wait 250 ms, doubled each time up to 30 s, unless you give `delay`; an abort stops them. `refetchOn`
fetches stale data again when the page is shown again, when the browser is back online, or on an interval while the
page is shown. A refetch while a request runs joins it.

### Making data stale: `invalidate`

```ts
import { invalidate } from 'fyrqo/store'

await invalidate(['product'])                  // every key that starts with 'product'
await invalidate((key) => key[1] === 42)       // every key that passes
```

Entries in use are fetched again (the promise resolves when they're done); the rest are marked stale and fetched
by their next reader.

### `cacheKey`: the last result across visits

`cacheKey` keeps the last result in session storage (`storage` changes where), so a revisit renders it at once
while it is fetched again. Without a `key`, resources with the same `cacheKey` on a page are one data set: two
islands that each call `resource(..., { cacheKey: 'releases' })` share `data`, `loading` and `error`, and the fetch
started last, by either of them, is the one whose answer (or error) is shown. An older fetch that answers later is
dropped, so a slow first request can't replace the newer result, on screen or in the cache. Without either, each
resource is on its own.

With a [source](#from-a-source), each of its values has a result and a saved copy of its own:
`resource(() => id.value, getProduct, { cacheKey: 'product' })` keeps product 1 and product 2 apart.
`invalidate(['product'])` reaches both. The storage keeps the newest copies of a `cacheKey`, at most `maxEntries`
(default 100). Session and local storage hold about 5 MB for all of your site, so set a lower number for large answers:
`{ cacheKey: 'search', maxEntries: 20 }`.

A copy is for the code that saved it. After a release that changes the code of your islands, the copies of the release
before are not used, so an island never starts with data in an old shape. A release that changes only server code keeps
them. To keep copies over every release, give them a `version` of your own, and raise it when the shape of the data
changes: `{ cacheKey: 'news', storage: 'local', version: 2 }`.

With client navigation, the router removes the copies in session and local storage when a session begins or ends. Those in
another storage are yours to remove: see [Signing out](/docs/sessions#signing-out).

## Writes: `mutation`

```ts
const save = mutation(
  async (todo: Todo) => {
    const answer = await fetch(`/api/todos/${todo.id}`, { method: 'PUT', body: JSON.stringify(todo) })
    if (!answer.ok) throw new Error('Not saved') // so the optimistic change is undone
    return answer.json()
  },
  {
    optimistic: (todo) => todos.update((list) => list.map((t) => (t.id === todo.id ? todo : t))),
    invalidate: [['todos']], // or (result, todo) => [['todos'], ['todo', todo.id]]
  },
)

await save.run(todo) // the result, or undefined when it failed
save.pending.value   // true while a write runs
save.error.value     // what the last write threw
save.data.value      // the last write's result
```

`optimistic` changes the page at once. When the write works, the resources under `invalidate` are fetched again. On the
server a mutation only runs its write.

When the write fails, its change is undone, and only its change: another write's optimistic change made since stays (it
is applied again over the undone state, but not over a newer answer of the server), and data the server sent in the
meantime is not replaced. A signal that something else has changed since, such as a list in which the visitor ticked
another row, does not go back to its old value: the resources under `invalidate` are fetched again, and the server's
answer replaces it. This needs `invalidate` as a list of keys. A function gets the result of a write that worked, so it
is not called then, and a warning in development tells that the page may show what was not saved.

`optimistic` can change [`reactive`](/docs/signals#reactive-write-it-as-plain-javascript) state too:
`optimistic: (todo) => { state.todos.push(todo) }`. That is undone key by key and item by item, so a row added or a
field typed in the meantime stays, and nothing is fetched for it.

## API

The storage drivers and the helpers of this page, from `fyrqo/store`. Every export of it is in the
[API reference](/docs/api).

<!-- api:start fyrqo/store: persisted, searchParam, resource, ResourceOptions, Resource, invalidate, mutation, MutationOptions, Mutation, webStorage, indexedDBStorage, memoryStorage, StorageDriver (generated by scripts/gen-api-docs.ts) -->

### `persisted`

A single persisted value shared across the page (and tabs, with `sync`).

```ts
const theme = persisted('theme', 'system')
```

```ts
function persisted<T>(key: string, initial: T, options?: Omit<PersistOptions<{
    value: Signal<T>;
}>, 'key' | 'pick' | 'omit'>): Signal<T>
```

### `searchParam`

A string signal mirrored to a URL query parameter (`?name=value`), using `history.replaceState`.
Back/forward and client navigation update it. On the server it holds `initial`.

```ts
function searchParam(name: string, initial?: string): Signal<string>
```

### `resource`

Async data with its state. In the browser it fetches at once (or when `source` gives a value, and again when the
value changes, aborting the old request). The server fetches nothing: there it shows `initial`, or it is `loading`.

```ts
const product = resource(() => id.value, (id, { signal }) => api(`/products/${id}`, { signal }), { key: (id) => ['product', id] })
```

```ts
function resource<T>(fetcher: (ctx: FetchContext) => Promise<T>, options?: ResourceOptions<T>): Resource<T>
```

### `ResourceOptions`

Options of `resource`.

| Member | Type | What it is |
| --- | --- | --- |
| `initial?` | `T` | The value of `data` before the first fetch ends, and during server rendering. |
| `key?` | `ResourceKey \| ((source: S) => ResourceKey)` | Resources with one key share one entry: its data, its state and the request in flight. With a source, a function of the source's value. Results under one key must be of one type. |
| `cacheKey?` | `string` | Keep the last result in storage under this key, so revisits render it at once while it is fetched again. Without `key`, resources with one `cacheKey` share their entry, one for each value of the source. |
| `storage?` | `StorageKind \| StorageDriver` | Where the `cacheKey` copy is kept. Default `'session'`. |
| `version?` | `number` | The version of the `cacheKey` copy: one of another version is not used. Default: the build, so a release that changes the code of an island starts without copies. With your own, they stay until you raise it. |
| `reconcile?` | `boolean \| ReconcileOptions` | A result keeps the objects of the last one that didn't change, so an equal answer updates nothing. `key` names the field that identifies array items (default `'id'`); `false` sets results as they come. |
| `staleTime?` | `number` | How long a result is fresh (ms): no fetch on use, focus or reconnect until then. Default `0`. |
| `gcTime?` | `number` | How long a shared entry nothing uses is kept (ms). Default 5 minutes. |
| `maxEntries?` | `number` | The most shared entries kept that nothing uses; past it, the least recently used goes. Also the most copies that one `cacheKey` keeps in its storage. Default 100. |
| `keepPrevious?` | `boolean` | Keep showing the last data while the next source's first fetch runs. Default `false`. |
| `retry?` | `number \| RetryOptions` | Try a failed fetch again: a count, or a count and the wait before each. Default `0`. |
| `refetchOn?` | `RefetchOn` | Fetch again when the page is shown, when back online, or on an interval. Default: none. |

### `Resource`

What `resource` returns.

| Member | Type | What it is |
| --- | --- | --- |
| `data` | `ReadonlySignal<T \| undefined>` | The last value fetched: `initial` (or `undefined`) until the first one arrives. |
| `error` | `ReadonlySignal<unknown>` | What the last fetch threw; `undefined` while one runs and after one that worked. |
| `loading` | `ReadonlySignal<boolean>` | Whether a fetch is running. |
| `status` | `ReadonlySignal<ResourceStatus>` | Where the resource is (`idle`, `loading`, `refreshing`, `success`, `error`). |
| `updatedAt` | `ReadonlySignal<number>` | When `data` last arrived (`Date.now()`), `0` before it has. |
| `refetch` | `(): Promise<void>` | Fetches again, even when fresh; resolves when done. |

### `invalidate`

Marks the shared entries whose key starts with `filter` (or passes it) stale, and fetches again the ones in use.

```ts
await invalidate(['product'])
```

```ts
function invalidate(filter: KeyFilter): Promise<void>
```

### `mutation`

A write to the server with its state, an optimistic update undone when it fails (each write undoes only its own
change, even with others on the page), and the resources it makes stale. One that worked also lets go of the pages
that client navigation fetched ahead of it.

```ts
const save = mutation((todo: Todo) => api.save(todo), {
  optimistic: (todo) => todos.update((list) => list.map((t) => t.id === todo.id ? todo : t)),
  invalidate: [['todos']],
})
```

```ts
function mutation<I, R>(write: (input: I) => Promise<R>, options?: MutationOptions<I, R>): Mutation<I, R>
```

### `MutationOptions`

Options of `mutation`.

| Member | Type | What it is |
| --- | --- | --- |
| `optimistic?` | `(input: I) => void` | Changes the page at once, as if the write had worked; undone on its own when it fails. |
| `invalidate?` | `readonly KeyFilter[] \| ((result: R, input: I) => readonly KeyFilter[])` | The resource keys to mark stale and fetch again when the write worked. A list of keys also counts when it failed and something else has changed a signal since that `optimistic` changed. |

### `Mutation`

What `mutation` returns.

| Member | Type | What it is |
| --- | --- | --- |
| `run` | `(input: I): Promise<R \| undefined>` | Runs the write: its result, or `undefined` when it failed (the error is in `error`). |
| `pending` | `ReadonlySignal<boolean>` | Whether a write is running. |
| `error` | `ReadonlySignal<unknown>` | What the last write threw; `undefined` while one runs and after one that worked. |
| `data` | `ReadonlySignal<R \| undefined>` | The last write's result. |

### `webStorage`

`localStorage` / `sessionStorage`, JSON-encoded.

```ts
function webStorage(kind: 'local' | 'session'): StorageDriver
```

### `indexedDBStorage`

IndexedDB key-value storage (database `fyrqo`, object store `kv`). Values are structured-cloned.

```ts
function indexedDBStorage(dbName?: string): StorageDriver
```

### `memoryStorage`

In-memory storage (also the fallback when browser storage is unavailable).

```ts
function memoryStorage(): StorageDriver
```

### `StorageDriver`

Storage drivers. Every method may be sync or async. The built-in ones swallow their failures (quota, private
mode); a store reports a custom driver's, thrown or rejected, to the page's `error` event.

| Member | Type | What it is |
| --- | --- | --- |
| `get` | `(key: string): unknown \| Promise<unknown>` |  |
| `set` | `(key: string, value: unknown): void \| Promise<void>` |  |
| `remove` | `(key: string): void \| Promise<void>` |  |

<!-- api:end -->
