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
    migrate: (data, from) => (from < 2 ? { items: upgrade(data.items) } : data),
    pick: ['items'],          // or omit: ['draft']
    sync: true,               // other tabs update live (default true)
    debounce: 150,            // coalesce bursts of writes (ms)
    enabled: () => consent.value.preferences, // only save with consent (default true)
  },
})
```

| Storage | Best for |
| --- | --- |
| `local` | Small preferences. Synchronous, so the data is there before the first paint after hydration |
| `session` | Per-tab state that survives reloads |
| `indexeddb` | Larger data (carts, drafts, offline caches). Async: wait for `$ready` or check `$hydrated` |
| `memory` | Tests and SSR |

If storage is unavailable (private mode, quota exceeded, blocked cookies), Fyrqo falls back to memory and keeps working. Storage errors never throw into your components.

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

## Consent

Laws like the GDPR and ePrivacy may require consent before you store non-essential data on a visitor's device. Pass `enabled` (a boolean, or a function that's re-checked whenever the signals it reads change):

```ts
import { persisted, defineStore } from 'fyrqo/store'

// The consent choice itself is essential, so it may be saved.
export const consent = persisted('consent', { preferences: false })

export const prefsStore = defineStore('prefs', setup, {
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
    <CartList />
  </Show>
)
```

A field changed before the read arrives is kept: when the saved copy comes in, the fields edited meanwhile keep their new value, the others take the saved one, and the result is saved. Nothing is written before the read has arrived, so an early edit can't replace the saved copy with defaults.

## Cross-tab sync

With `sync` (on by default), every write tells the other tabs which fields changed, over a `BroadcastChannel` named after the storage key. Other tabs apply them in one batch and **don't send them back**, so there are no loops. Turn it off with `sync: false`.

Two tabs can change the store at the same moment (inside one `debounce` delay, for instance):

- **Different fields**: both changes are kept, in both tabs and in storage. A tab only sends the fields it changed, so it can't undo a change to a field it never touched.
- **The same field**: the later write wins, and it is the same one in every tab and in storage, whatever order the tabs hear of the two changes in.

Every message carries the store's `version`, and a tab takes only messages of its own. During a deploy, a tab of the previous release (a store that keeps dollars, `version: 1`) and one of the next (cents, `version: 2`) ignore each other's changes, before any field moves: a partial message can't go through `migrate`, which upgrades a whole saved copy. Each keeps its own values until it is reloaded; the saved copy is the one written last, and `migrate` upgrades it when a newer tab loads it. A tab of an earlier Fyrqo, whose messages carry no version, is ignored too. Bump `version` whenever the shape of a field changes, and when two versions must not replace each other's saved copy at all, give the new one its own `key` and import the old copy explicitly.

Try it: open the [showcase](/showcase) in two tabs and add something to the cart.

## Migrations

Persisted data is stored as `{ v: version, d: data }`. When the stored version is lower than the store's, `migrate(data, fromVersion)` runs before the data is applied, and the upgraded data is saved again on the next write. Fields that are no longer signals are ignored.

## Custom drivers

Any `{ get, set, remove }` object works, sync or async:

```ts
import type { StorageDriver } from 'fyrqo/store'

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
  set: async (key, value) => void (await kv(key, { method: 'PUT', body: JSON.stringify(value) })),
  remove: async (key) => void (await kv(key, { method: 'DELETE' })),
}

defineStore('settings', setup, { persist: { storage: remote } })
```

When a driver fails, by throwing or with a promise that rejects, the store keeps working in memory and reports the error to the page's `error` event (`reportError`, where an error tracker sees it), never as an unhandled rejection:

- **A failed read** leaves the store at its defaults (and `$ready` resolves). Nothing is written over the copy it could not read: the next change reads again first, and once a read works, the changes made meanwhile are merged with the saved copy and saved.
- **A failed write or removal** leaves the value on screen. The next change writes again, with every field, the one whose write failed included. Writes stay in order: a failed one doesn't hold back the next.

Return the driver's promise (not `void fetch(...)`) so a failure is seen and writes keep their order.

## One-off values: `persisted`

For a single value, skip the store:

```ts
import { persisted } from 'fyrqo/store'

const dismissed = persisted('banner-dismissed', false)
dismissed.value = true // saved and synced

// Same options as a store's `persist` (except key/pick/omit):
const draft = persisted('draft', '', { storage: 'session', debounce: 300, enabled: () => consent.value.preferences })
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
- **Prerendered pages** get a tiny head script that sets the attributes from `localStorage` before the first paint.
- **Every open tab** follows a change at once.
- `attribute` names the `<html>` attribute (default `data-` and the name in kebab case). `preferences.cookie` and `preferences.maxAge` in the config rename the cookie and set how long it is kept; `preferences.storageKey` renames the `localStorage` key (`fyrqo-prefs`), which two apps on one origin each need their own of.

The [language](/docs/i18n) works the same way. Fyrqo defines no colour theme preference of its own: a UI library declares its settings with `preference()`.

## URL state: `searchParam`

A string signal mirrored to the query string, for filters, tabs and search boxes that should survive a refresh and be shareable:

```ts
import { searchParam } from 'fyrqo/store'

const filter = searchParam('filter', 'all') // ?filter=done
```

It updates with `history.replaceState`, and follows back/forward navigation and [client navigation](/docs/navigation): an island that stays mounted while a link changes the query (from `?filter=due` to `?filter=paid`) shows the new value once the navigation has ended. A navigation that is refused or overtaken changes nothing, and after a redirect it reads the URL the navigation ended at. Its listeners go when the island is disposed.

## Async data: `resource`

```ts
import { resource } from 'fyrqo/store'

const releases = resource(() => fetch('/api/releases').then((r) => r.json()), {
  cacheKey: 'releases', // show the last result instantly, then revalidate
})

releases.loading.value // boolean
releases.data.value    // T | undefined
releases.error.value   // unknown
await releases.refetch()
```

Resources with the same `cacheKey` on a page are one data set: two islands that each call `resource(..., { cacheKey: 'releases' })` share `data`, `loading` and `error`, and the fetch started last, by either of them, is the one whose answer (or error) is shown. An older fetch that answers later is dropped, so a slow first request can't replace the newer result, on screen or in the cache. Without a `cacheKey`, each resource is on its own.

## API

The storage drivers and the helpers of this page, from `fyrqo/store`. Every export of it is in the
[API reference](/docs/api).

<!-- api:start fyrqo/store: persisted, searchParam, resource, ResourceOptions, Resource, webStorage, indexedDBStorage, memoryStorage, StorageDriver (generated by scripts/gen-api-docs.ts) -->

### `persisted`

A single persisted value shared across the page (and tabs, with `sync`).

```ts
const theme = persisted('theme', 'system')
```

```ts
function persisted<T>(key: string, initial: T, options?: Omit<PersistOptions<never>, 'key' | 'pick' | 'omit'>): Signal<T>
```

### `searchParam`

A string signal mirrored to a URL query parameter (`?name=value`), using `history.replaceState`.
Back/forward and client navigation update it. On the server it holds `initial`.

```ts
function searchParam(name: string, initial?: string): Signal<string>
```

### `resource`

Async data with loading/error state. In the browser it starts fetching immediately; during server
rendering it stays at `initial` (load server data with a route `loader` instead).

```ts
function resource<T>(fetcher: () => Promise<T>, options?: ResourceOptions<T>): Resource<T>
```

### `ResourceOptions`

Options of `resource`.

| Member | Type | What it is |
| --- | --- | --- |
| `initial?` | `T` | The value of `data` before the first fetch ends, and during server rendering. |
| `cacheKey?` | `string` | Cache the last result under this key so revisits render instantly (stale-while-revalidate). Resources with one key on a page are one data set: they share `data`, `loading` and `error`, and the latest fetch any of them started is the one that sets them, so an older answer arriving later can't replace a newer one. |
| `storage?` | `StorageKind \| StorageDriver` | Where the cached result is kept. Used with `cacheKey`. Default `'session'`. |
| `reconcile?` | `boolean \| ReconcileOptions` | A result keeps the objects of the last one that didn't change, so an equal answer updates nothing (RFC 0016). `key` names the field that identifies array items (default `'id'`); `false` sets results as they come. Default `true`. |

### `Resource`

What `resource` returns.

| Member | Type | What it is |
| --- | --- | --- |
| `data` | `ReadonlySignal<T \| undefined>` | The last value fetched: `initial` (or `undefined`) until the first one arrives. |
| `error` | `ReadonlySignal<unknown>` | What the last fetch threw; `undefined` while one runs and after one that worked. |
| `loading` | `ReadonlySignal<boolean>` | Whether a fetch is running. |
| `refetch` | `(): Promise<void>` | Fetches again; resolves when done. |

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
