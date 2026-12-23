# RFC 0016: Updates only for real changes, keyed lists, and complete async state

- Start date: 2026-12-11
- Author(s): axxra
- Status: implemented (2026-12-15; accepted 2026-12-11). The last part, `sync` across server instances, takes the
  app's pub/sub broker (`drivers.pubsub`), and realtime rooms use the same broker (see Decided)
- Tracking issue:

## Summary

The page should update only what really changed, whatever the data came from: a fetch, the server, storage or
another tab. Lists should keep their rows, and async state should handle the cases real apps hit. Ten parts:
1. equality options for signals and computeds;
2. `reconcile()`, which keeps the old objects for equal data, applied automatically wherever data arrives from
   outside;
3. keyed `For`;
4. fine-grained nested state;
5. nested updates (one key, merges, array operations) in either a mutable or an immutable style;
6. a full async data layer: resources and mutations;
7. typed serialization for the server handoff and storage;
8. the store lifecycle: defaults and baselines, reset and revert, dirty tracking, undo and redo, validation,
   expiry, and keyed instances;
9. who can read and write a store: read-only APIs, route-scoped stores, and providers;
10. the same stores on the server, in request, session or app scope.

## Motivation

Measured against the code at the time of writing:

| Case | Today | Result |
| --- | --- | --- |
| A signal set to the same number or string | `Object.is`: nothing happens | Right |
| A refetch returns the same JSON | A new object: everything that reads it updates | Wasted work, and anything derived from it recomputes |
| A refetched list with one changed item | `For` keys rows by object identity: every row is destroyed and recreated | Focus, typed input, scroll inside rows and animations are lost |
| Server snapshot, then saved copy, then cross-tab data, all equal | Each one sets the fields again | Repeated updates on start |
| A nested field (`user.address.city`) changes | The whole `user` signal changes | Everything that reads `user` updates |
| A resource whose input changes (a route param, a search box) | Refetch by hand; the old request isn't cancelled | Extra requests, and stale responses race the new one (the result is ignored, but the request still runs) |
| Two components fetching the same key | Two requests | Duplicate traffic |
| A `Date`, `Map`, `Set` or `BigInt` in a store, in a server handoff or in storage | Plain JSON | Comes back as a string or `{}`, with the type still saying `Date` |

Modern libraries solve each of these: Solid's `equals` and `reconcile`, Angular's `equal` and `linkedSignal`,
TanStack Query's structural sharing, deduplication, `staleTime`, retries, focus refetch and optimistic mutations,
and devalue-style serialization in SvelteKit and Qwik. Fyrqo should match them, in its size budget.

## Detailed design

### 1. Equality

```ts
signal(value, { equals })    // and computed(fn, { equals })
```

- `equals` is `Object.is` (the default, unchanged), `false` (always notify, for values mutated in place), or
  `(a, b) => boolean`. `shallow` (own keys or array items compared with `Object.is`) and `deep` are such functions.
- `shallow` and `deep` live in `fyrqo/store`, so the core runtime only gains the option. (Implemented as imported
  functions rather than the strings `'shallow'`/`'deep'` first proposed: a string would make the core runtime carry
  both comparisons.) The runtime budget is
  checked, and raised with a reason if it must be.

### 2. `reconcile()`: keep what didn't change

```ts
import { reconcile } from 'fyrqo/store'
data.value = reconcile(data.peek(), next, { key: 'id' })
```

- It returns `next`, but every part that's deep-equal to the old value is the old object, and array items are
  matched by `key` (or by index without one).
- So: equal data gives back the very same reference, and nothing updates. One changed item gives a new array with
  only that item new, and only that row updates.
- Applied automatically where data comes from outside:
  - the server snapshot,
  - saved data from storage,
  - cross-tab messages,
  - `resource` results,
  - `searchParam` with a parser.

  Turn it off per store or resource with `reconcile: false`. The key is `key` in the options, default `'id'` when
  items have one.

### 3. Keyed lists

```tsx
<For each={todos.value} key={(t) => t.id}>
  {(todo, index) => <TodoRow todo={todo()} index={index()} />}
</For>
```

- With `key`, rows are matched by key, not by identity. A row whose item changed is updated in place (focus,
  input and animations stay). `todo` is then an accessor, because the item can change under the same row.
- Without `key`, the behaviour is unchanged: identity, with the item as a plain value. The types follow the props
  (overloads), so existing code compiles as is.

### 4. Fine-grained nested state

```ts
import { reactive } from 'fyrqo/store'
const user = reactive({ name: 'Ada', address: { city: 'London' }, tags: ['a'] })
user.address.city = 'Paris' // only what reads user.address.city updates
```

- A proxy with one signal per property, created on first read. Arrays track by index and by length. `Map` and
  `Set` are supported.
- `reconcile` writes into it property by property (`set(user, reconcile(…))`). Store fields can be `reactive`.
- It's in `fyrqo/store`, outside the core budget. Plain signals stay the default teaching path.
- `linked(source, compute)`: a writable value that resets whenever `source` changes. An example: the selected item
  resets when the list's filter changes. This is Angular's `linkedSignal`.

### 5. Updating nested data: objects, arrays, merges

The app chooses one of two styles per value. Both produce the minimal change, so only what reads the changed
part updates:

**Mutable style**, with `reactive` (part 4): write as plain JavaScript.

```ts
user.address.city = 'Paris'
todos.push({ id: 3, title: 'New', done: false })
todos.find((t) => t.id === 2)!.done = true
```

**Immutable style**, with plain signals: a copy-on-write `update` that shares everything it didn't touch, plus
helpers for the common shapes.

```ts
import { merge, remove, setIn, upsert, move } from 'fyrqo/store'

user.update(draft((d) => { d.address.city = 'Paris' }))      // copy-on-write, like Immer (see Decided)
setIn(user, ['address', 'city'], 'Paris')                       // one key at a path (typed paths)
merge(user, { address: { zip: 'W1' } })                         // deep merge of a partial
merge(settings, patch, { arrays: 'replace' })                   // 'replace' (default) | 'concat' | 'byKey'
upsert(todos, { id: 2, done: true }, { key: 'id' })             // update the item with that key, or add it
remove(todos, (t) => t.done)                                     // by predicate, or by key: remove(todos, 2, { key: 'id' })
move(todos, 0, 3)                                                // reorder
```

- `signal.update(fn)` is in the core: a draft when `fn` mutates, or the return value when it returns one. The
  draft machinery is in `fyrqo/store`, loaded only when used.
- Paths in `setIn` are type-checked against the value's type, so a wrong key or value type is a type error.
- `merge` copies only what differs (it uses `reconcile`). `undefined` in a partial leaves a key as it is, and
  `null` sets it. `arrays: 'byKey'` merges array items by `key`.
- All of them batch: one update, however many keys change.
- A custom strategy is just a function: `signal.update((value) => myMerge(value, patch))`. Nothing is forced.
- Edge cases (each gets a test):
  - a merge into a missing nested object (it's created);
  - a merge of an array into an object, or the reverse (the partial wins, with a development warning);
  - `upsert` with duplicate keys;
  - a draft returned and mutated in the same call (an error);
  - frozen values (copied, not mutated);
  - `Date`, `Map` and `Set` inside drafts.

### 6. Async data

`resource` grows the options real apps need. All of them are optional, and existing calls behave as today:

```ts
const product = resource(
  () => (id.value ? { id: id.value } : null), // tracked; null means don't fetch
  ({ id }, { signal }) => fetch(`/api/products/${id}`, { signal }).then((r) => r.json()),
  {
    key: ({ id }) => ['product', id], // shared cache and deduplication across components
    initial: data.product,            // from the loader: no request on start while it's fresh
    staleTime: 30_000,
    keepPrevious: true,               // keep showing the last product while the next one loads
    retry: { count: 3, delay: (n) => 2 ** n * 250 },
    refetchOn: { focus: true, reconnect: true, interval: 0 },
  },
)
```

- **Source.** When the source function's value changes, the resource refetches. The old request is aborted
  through the `AbortSignal` passed to the fetcher, and also when the owner is disposed. `null` or `false` means
  idle.
- **Shared cache.** Resources with the same key share one in-memory entry and one request in flight.
  `invalidate(key | prefix | predicate)` marks entries stale and refetches the ones in use. The cache is bounded:
  an entry nothing uses is freed after `gcTime` (default 5 minutes), and past `maxEntries` the oldest go first
  (defaults in `defaults.ts`; RFC 0017). `cacheKey` (persisted) stays for instant revisits: at most `maxEntries`
  copies each, for the browser code of the build that saved them, or for the resource's own `version`.
- **State.** `status: 'idle' | 'loading' | 'refreshing' | 'success' | 'error'`, next to `data`, `error`,
  `loading` and `updatedAt`. `<Suspense>` and `<Await>` work with resources as they do with promises.
- **Mutations:**

  ```ts
  const save = mutation((todo: Todo) => api.save(todo), {
    optimistic: (todo) => todos.update((list) => list.map((t) => (t.id === todo.id ? todo : t))),
    // rollback is automatic: the optimistic change is undone on failure
    invalidate: ['todos'],
  })
  await save.run(todo) // save.pending, save.error
  ```

  Two optimistic mutations on the same data roll back in the right order: each restores only its own change.
- **Server.** During server rendering a resource uses `initial` (from the loader) and never fetches. A resource
  that has `initial` and no `staleTime` refetches once in the browser, as today.

### 7. Typed serialization

- The server handoff and the storage drivers use a small serializer that keeps `Date`, `Map`, `Set`, `BigInt`,
  `URL`, `RegExp`, `undefined`, `NaN`/`±Infinity` and repeated or circular references. It's the same format in the
  TS and Rust runtimes (spec).
- Saved data that is already in plain JSON still reads (the envelope gains a format flag).
- A value it can't serialize (a function, a class instance without `toJSON`) is an error in development that
  names the store and the field. It's never silently dropped.

### 8. Store lifecycle: initial state, baselines, changes, history

"Initial state" means two different things in apps, and both are needed:

| Name | What it is | Typical use |
| --- | --- | --- |
| **defaults** | What `setup` returns: the values the store is created with | "Clear filters", sign-out |
| **baseline** | The last state known to be saved: the server's snapshot or the saved copy when the store starts, then whatever `$commit()` marks | "Discard changes", "unsaved changes" warnings, a form's dirty state |

```ts
const settings = useStore(settingsStore)

settings.$reset()                    // back to defaults (today's behaviour, unchanged)
settings.$reset(['filters'])         // only these fields
settings.$revert()                   // back to the baseline
settings.$revert(['email'])          // one field
settings.$dirty                      // signal: anything differs from the baseline (deep, via reconcile)
settings.$changes()                  // { email: { from, to }, 'address.city': { from, to } }: what and where
settings.$isDirty('email')
await api.save(settings.$snapshot())
settings.$commit()                   // the current state becomes the baseline
```

- **Defaults** are remembered as created, so `$reset` is exact even after merges, migrations or loads.
- **The baseline** is set once the store has its starting data (server snapshot or saved copy, after `source`
  decides), and by `$commit()`. Reconciled, equal data never makes a store dirty.
- **Unsaved-changes guard**, opt-in: `guard: 'dirty'` asks before leaving the page while `$dirty` is true. It
  covers both a client navigation (the router's cancelable `fyrqo:navigate-start`) and closing or reloading the
  tab (`beforeunload`).
- **History:**
  - `history: { limit: 50, fields?, groupMs: 300 }` gives `$undo()`, `$redo()`, `$canUndo` and `$canRedo`. Rapid
    changes within `groupMs` are one step (typing), and `$batch(fn)` makes anything one step.
  - History is in memory and never persisted.
  - `$commit()` keeps it; `$reset()` and `$revert()` are undoable steps themselves.
- **Subscribe outside components:** `$subscribe((state, changes) => …, { fields? })` returns an unsubscribe. It's
  for analytics, logging and syncing to non-reactive code.
- **Selectors:** `select(store, (s) => s.items.length, { equals })` is a computed that updates only when its
  result changes.
- **Instances:** stores are global by default (one per page; one per request on the server, as today).
  `useStore(def, { key: 'editor-2' })` gives an independent instance per key, for two editors or a list of
  widgets. `$dispose()` ends one: it stops its effects, persistence and cross-tab sync, and frees it.
- **Validation:** `schema` (any Standard Schema validator: Zod, Valibot, ArkType…) checks data arriving from
  outside: the server snapshot, storage and other tabs. Invalid saved data is dropped (and reported in
  development) instead of breaking the page. That covers a corrupted `localStorage` and old data a migration
  missed.
- **Expiry:** `persist.maxAge` (ms) drops saved data older than that, for drafts and caches. The age is measured
  from the write time, which is stored in the envelope.
- **Cross-tab conflicts** use the same rule as the first render: `source` (`'storage'`, `'server'`, or the merge
  function) also decides what happens when another tab writes.
- **Devtools:** in development, stores register on `globalThis.__FYRQO_STORES__` with their snapshot, changes and
  history, for a devtools panel later. Nothing is registered in production builds.
- **Not planned:** encrypting saved data in the browser. The key would have to be in the page too, so it would only
  give a false sense of security. Secrets belong on the server.

### 9. Who can read and write a store

Keep it simple: the store's own code decides. There are no access-control lists.

**Read-only by design.** What `setup` returns is the store's API. Return read-only values and the functions allowed
to change them:

```ts
export const cartStore = defineStore('cart', () => {
  const items = signal<Item[]>([])
  const add = (item: Item) => upsert(items, item, { key: 'id' })
  return { items: readonly(items), total: computed(() => sum(items.value)), add }
}, { writable: false })

const cart = useStore(cartStore)
cart.add(item)        // allowed
cart.items.value = [] // type error: items is read-only
cart.$patch({})       // type error: writable: false hides $patch and $reset
```

- `readonly(signal)` returns the same signal typed as `ReadonlySignal`. It's free at run time (an identity
  function).
- `writable: false` removes `$patch`, `$reset` and `$revert` from the store's type, so only its functions change it.
  The default stays `true`, so existing stores keep working.
- The `$` members know the store's fields and what each holds: `StoreData<T>` is the type of a snapshot, `StorePatch<T>`
  of a patch (it leaves out read-only fields). Names of fields (`$reset`, `pick`, `handoff`, `history({ fields })`) are
  those of `StoreData<T>`: no functions and no constants.

**Only on some routes.**

```ts
defineStore('checkout', setup, { routes: ['/checkout/**'] })
```

- The state lives while the URL matches. Leaving those routes (by client navigation) disposes it and clears its
  saved copy, so a checkout wizard starts clean next time.
- In development, `useStore` outside those routes is an error that names the store, the route and where it was
  called. In production builds the check is removed: it guards against mistakes, not attackers.

**Only in part of the page.** `provideStore(def)` in a layout or component gives the components below it their own
instance, and keyed instances (part 8) give one per key: one per editor, one per list widget. `useStore` without a
provider uses the global instance, as today.

**What this is not.** Browser code can't keep a secret from the person using the browser: devtools can read any
store. Real protection is on the server:
- guards on routes (RFC 0018);
- loaders that send only what the user may see;
- server-only code (RFC 0015).

The docs say so where the options are described.

### 10. The same stores on the server: request, session and app scopes

Today a store on the server lives per request only while a page renders. Outside rendering (in hooks, endpoints,
actions) each `useStore` call creates a fresh instance, so a hook and a loader can't share state. Stores become
usable everywhere on the server, with an explicit scope:

```ts
defineStore('cart', setup)                                    // scope: 'request' (default)
defineStore('wizard', setup, { scope: 'session' })            // per signed-in user or visitor
defineStore('flags', setup, { scope: 'app', handoff: false }) // one per server instance, shared by all requests
```

| Scope | One instance per | Sent to the browser | Typical use |
| --- | --- | --- | --- |
| `request` (default) | Request: the same one in hooks, loaders, actions, endpoints and rendering | Yes, when used in rendering | Data assembled for this response |
| `session` | Session (RFC 0018's store). Loaded on first use, saved at the end of the request if it changed (`$dirty`) | Yes, when used in rendering | Multi-step flows, per-user preferences kept on the server |
| `app` | Server instance, shared by every request and user | Never by default | Caches, feature flags, configuration loaded at start, counters |

- **`useStore(def)` is the same call in an island, a loader, an endpoint or a hook.** The scope decides which
  instance it gets.
- **Safety:**
  - `app` state is never handed to the browser unless `handoff` says which fields may go, because it's shared by
    every user.
  - Using an `app` store in rendering without `handoff` is a development warning.
- **`handoff`:** for any scope, `true`, `false`, or a list of fields. It controls what goes into `fyrqo-state`,
  so server-only fields such as tokens never reach the HTML.
- **Server-only and browser-only stores:**
  - a store in a `*.server.ts` file (RFC 0015) is server-only, and its code never reaches the browser;
  - `scope: 'browser'` means no server instance: the server renders the defaults.
- **Saving on the server:** `session` and `app` stores take `persist` like browser stores, with a server driver
  chosen by the app:
  - `ctx.kv` or any binding: `persist: { storage: kvStorage('STATE') }` for Workers KV;
  - D1 or SQLite through `ctx.db`;
  - Durable Objects, Redis/Valkey, or the app's own `StorageDriver`.

  Without `persist` they live in memory only. The default is the per-request store; whether anything is global or
  saved is the app's choice.
- **Across instances:** `app` state lives in one process or isolate. That's documented plainly: on Workers it's
  per isolate, and with three servers there are three copies. For state shared by every instance, `sync` takes an
  adapter: `ctx.kv`, the pub/sub adapter (the app's broker: Redis/Valkey, NATS…), Durable Objects, or the app's own.
- **Concurrent requests:** signal writes are synchronous, so a single update can't interleave with another.
  `$queue(async (s) => …)` runs async read-modify-write steps on one instance one at a time, for `app` and
  `session` stores.
- **Route scoping (part 9)** applies on the server too: `routes` limits where a store may be used, as a
  development check.
- **Memory (RFC 0017):**
  - `request` instances are freed when the response ends;
  - `session` instances are cached only for the request;
  - `app` stores are the app's own data, but `history` and resource caches inside them stay bounded.

  The leak tests cover all three.
- **Both runtimes:** stores written in portable TS compile to Rust with the same scopes. An `app` store is shared
  state behind a lock, and `session` uses the same session format.

## Edge cases covered (each gets a test)

- **Races and lifetimes:** a response for an old source value arriving after the new one (dropped, and its
  request aborted); a component disposed mid-fetch (aborted, no writes after disposal).
- **Equality:** `equals: false` on in-place mutation; `NaN` stays equal to `NaN`; `-0` vs `+0` follows
  `Object.is`.
- **Reconcile:** items without a key, duplicate keys (they fall back to index for the duplicates, with a
  development warning), reordered items (rows move, nothing is recreated), items removed while a row has focus.
- **Retries and refetching:** retry with backoff stops on abort; focus or reconnect refetch while a request is
  running (deduplicated).
- **Mutations:** an optimistic mutation that fails after another one succeeded; an invalidation during a
  mutation.
- **Storage and handoff:**
  - storage quota exceeded (the write is dropped, with a warning, and the app keeps working);
  - saved data in an old format (`migrate`);
  - a server snapshot and saved data that are both missing.
- **Lifecycle:**
  - `$revert` before the baseline is set (it reverts to the defaults);
  - `$commit` during an async load (the load still decides the baseline only if nothing was committed);
  - undo across a `$reset`;
  - history with `reactive` fields and drafts;
  - a keyed instance disposed while a resource writes to it (the write is dropped);
  - the guard with a client navigation and with a reload;
  - `schema` rejecting the server snapshot (the defaults are kept, and development shows the error);
  - `maxAge` with a clock change (a write time in the future counts as expired).
- **Access:**
  - a route-scoped store used on a page outside its routes (development error; nothing in production);
  - leaving and coming back to its routes (a fresh instance, the saved copy cleared);
  - a provider nested in a provider of the same store (the nearest wins);
  - `writable: false` with `persist` and cross-tab sync, which still apply their data.
- **Server scopes:**
  - a hook, a loader and an endpoint in one request share the `request` instance;
  - two users never see each other's `request` or `session` state, including under concurrent requests;
  - an `app` store in rendering without `handoff` (warning, nothing serialized);
  - a `session` store changed in an action and then a redirect (saved);
  - a `session` store when the session expires (back to the defaults);
  - `$queue` with a throwing step (the next step still runs);
  - an `app` store across a graceful restart (starts from `setup` again).
- **Graph and SSR:**
  - a cycle between computeds (a clear error naming them, not a stack overflow);
  - nothing tracked or fetched during SSR;
  - hydration with reconciled data (no update when it's equal).

## Docs

The state docs stay easy to start with, and complete for those who need everything. Each page has three layers, in
this order:

1. **Start with "which tool do I use?"** A table at the top of [State management](/docs/state-management):

   | You need | Use |
   | --- | --- |
   | State inside one component | `signal`, `computed` |
   | State shared across islands and pages | `defineStore` / `useStore` |
   | One saved value (a draft, a toggle) | `persisted` |
   | A setting that changes how the page looks before it paints | `preference`, or `persist.reflect` |
   | State someone can share or bookmark | `searchParam` |
   | Data from an API | `resource`, and `mutation` to change it |
   | Server data shown on first render | the route's `loader`, passed as props or used as `initial` |

2. **Scenarios, each with a complete example** (code that runs as shown, tested in CI by extracting it):
   - a cart: the server owns it, it updates optimistically, and the rollback is automatic;
   - theme and density with no flash;
   - a form with "unsaved changes", revert and undo;
   - a multi-step checkout scoped to its routes;
   - filters kept in the URL;
   - a list that refetches without losing focus;
   - two editors on one page;
   - a draft saved per tab that expires;
   - a store only its own functions can change;
   - saved data from an old version (migrate).

   Each scenario says why it is done that way, and the mistake it avoids.

3. **An API reference at the end of the page.** Every export the page uses, with:
   - its signature;
   - an options table (type, default, what it does);
   - its edge cases in one line each.

   It's generated from the TypeScript types and JSDoc, the way `config.md` is generated from the schema, and
   `bun run gen:check` fails when it drifts. The page never goes stale, and readers who only want the guide stop
   before it.

The same layout (which tool, scenarios, generated reference) applies to every guide page that documents an API, not
only state. The existing pages get the generated reference as the first step, and that includes the exports that
aren't documented today: `memoryStorage`, `webStorage` and `indexedDBStorage`, and the full `resource` options.

## Cost

- Core runtime: `equals` only, a few dozen bytes (budget re-measured; a raise needs its reason recorded in
  `framework-sizes.ts`).
- `fyrqo/store` gains `reconcile`, `reactive`, `linked`, the update helpers, `mutation`, the resource cache and
  the serializer. Each
  is tree-shaken, so an app pays only for what it imports. The `store` / `store-full` budgets are re-measured per
  feature.
- Keyed `For`: in the core `flow` module (it's how lists render), measured against the runtime budget.

## Alternatives

- **Recommend TanStack Query or another library**: a second state system with its own cache, SSR story and size;
  it doesn't know Fyrqo's server handoff or stores.
- **Deep equality by default**: costly on every write, and wrong for values mutated in place. An option per
  signal is better, plus `reconcile` where data comes from outside.
- **Virtual DOM diffing**: against Fyrqo's design (compiled, fine-grained updates). `reconcile` gives the same
  "only what changed" result at the data level.

## Adoption

Additive. The defaults stay as today (`Object.is`, identity-keyed `For`, plain resources), except that external
data is reconciled. That only removes updates that changed nothing; `reconcile: false` brings back the old
behaviour. Saved data stays readable.

## Implementation plan

Each part ships separately, with tests, docs and size measured:
1. `equals`; `reconcile` and its automatic use; keyed `For`.
2. `resource` (source, abort, key cache, `staleTime`, `keepPrevious`, `retry`, `refetchOn`, `invalidate`,
   `status`) and `mutation`.
3. `reactive`, then `linked`; `signal.update` with drafts, `setIn`, `merge`, `upsert`, `remove` and `move`.
4. The serializer (TS and Rust, spec, parity tests).
5. Store lifecycle: `$revert`, `$commit`, `$dirty`, `$changes`, `guard`, history, `$subscribe`, `select`,
   keyed instances, `$dispose`, `schema`, `maxAge`, and the development registry.
6. Access: `readonly`, `writable: false`, `routes`, `provideStore`.
7. Server scopes: `request` everywhere on the server, then `session`, `app`, `handoff`, `$queue` and `sync`, on both
   runtimes.

Docs land with each step (see Docs). The generated API reference comes first, before step 1.

## Decided

- **Keyed `For`** passes the item as an accessor.
- **`reconcile`** matches array items by `id` when they have one, and by index otherwise. `key` overrides it.
- **Drafts are asked for:** `signal.update(draft((d) => { … }))`, not a draft whenever `fn` mutates. The core
  can't tell before calling `fn` whether it will mutate, so it would have to make a draft every time (the draft
  code in every page's runtime), or have `fyrqo/store` install it on import (dropped by tree-shaking when the app
  imports nothing else from it). `draft` is loaded only by the apps that import it, and a function that mutates
  without it is a type error, since `update` takes `(prev) => T`.
- **`upsert` takes a whole item**, since it may add it; a partial update by key is
  `merge(list, [patch], { arrays: 'byKey' })`.
- **`maxEntries` bounds the unused entries** of the resource cache: entries in use are bounded by what is on the
  page (RFC 0017).
- **History is `history: history({ … })`**, a function rather than an options object: the store would have to
  contain the undo code to read `{ limit }`, in every page that has a store. Given as a function, it is loaded
  only by the apps that import it. Without it, `$undo` and `$redo` do nothing and `$canUndo` stays false.
- **`schema` checks a part as part of the whole**: a copy saved with `pick` and another tab's change carry some
  fields only, so the schema validates them merged into the current state, and only their fields are taken
  (from what it parsed). An async schema applies the data when it answers.
- **`maxAge` without a write time is expired**: a copy saved before write times were kept has no age, and
  expiring it is the safe reading for drafts and caches.
- **`guard: { message }`** words the question a client navigation asks (a function is read each time, for a
  translated message); browsers word their own on reload and close.
- **A disposed instance saves what waits for its write** before it stops, so `$dispose()` loses no edit.
- **`routes` matches paths as header rules do** (`pathMatches` in `#config/headers`: exact, or a prefix ending in
  `*`), so `/checkout/**` is written `/checkout/*`: one path syntax across the config, the server and the stores.
- **`provideStore(def, fn, { key? })`** follows `provide(ctx, value, fn)`. Without a key the instance lives with
  its provider only (not handed off or saved: two providers of one store would otherwise share its saved copy and
  server state); with one, it is that keyed instance. Context does not cross islands, which hydrate on their own.
- **A request scope for every request.** The handler runs each request in one (AsyncLocalStorage across `await`),
  holding its URL, stores and session; a render's scope starts from it with a state map of its own, so a store goes
  to the browser only when a render with islands used it, never because a hook did.
- **`$queue(step)`'s step takes no argument**: it closes over the instance it was called on, as `$batch` does.
- **A `session` store is kept in the session** (`fyrqo:<id>`), wherever `session.store` keeps its data, and saved
  when the response is ready (before the session cookie is written), only if it changed. So it takes no `persist`:
  the session store is its storage. Changes made while a page streams after its first bytes aren't saved.
- **An `app` store saves on the server only to an explicit `persist.storage` driver**, and syncs between threads
  only with `sync: true`; across servers, with the store option `sync: true` and the app's broker (below).
- **`sync: true` across server instances** is a store option of its own, not `persist.sync` (which is tabs, and
  threads): an `app` store kept in step needs no storage. The broker is `drivers.pubsub` in `src/hooks.ts` (the
  driver pattern of RFC 0023; the config is JSON and can't hold an object), `App::builder().pubsub(…)` in Rust: a
  `PubSub` with `publish(topic, message)`, `subscribe(topic, handler) → unsubscribe` and an optional `close()`. Fyrqo
  ships `memoryPubSub()` and the conformance checks (`pubsubConformance`), never a broker client.
  - **Messages are text**, not bytes: what is sent is JSON, every broker carries text as it is (Postgres `NOTIFY`
    carries nothing else), and bytes would be decoded back to the same text at each end.
  - **The message** (`fyrqo:store:<id>`): `{"f":1,"i":<instance>,"t":<time>,"v":<persist.version>,"d":<changed
    fields, serialized>}`, the same bytes on both runtimes (fixtures in `test/spec/fixtures/pubsub.json`).
  - **Last write wins per field, by `(t, i)`**: `t` is later than every change the instance has seen (a hybrid
    clock), `i` breaks a tie. Every instance ends with the same value whatever order messages arrive in, and a change
    made after another arrived wins over it. This is the thread sync's rule (a time and a tie-breaker per tab), with an
    instance id in place of the random fraction, so both runtimes compare the same values.
  - **No echo**: an instance ignores its own `i`, and a change applied from a message isn't published again.
  - **Only the same `version`**: during a deploy, the previous release's shape isn't applied.
  - **`$queue` stays per instance**; a new instance starts from `setup` (or its `persist` copy).
  - **Without a broker** `sync` warns once and stays per instance; on another scope than `app` it warns and does
    nothing.
- **Realtime rooms use the same broker** (`fyrqo:ch:<channel>`, `{"f":1,"i":…,"r":<room or null>,"m":<frame>}`):
  `to(room)` and `broadcast` reach every instance, `to('conn:<id>')` finds a connection on another one, and
  `presence` stays the instance's own. On Workers, Durable Objects already span instances.
- **`scope: 'browser'`** gives the server a fresh instance per use, never registered or handed off.
- **Stores in the Rust runtime** (`fyrqo::store`): a store module in portable TS compiles to a definition, its
  signals' first values, and its computeds, getters, plain values and synchronous actions as functions over the
  instance's slots. The scopes are the TS runtime's: `request` per request (hooks, loaders, endpoints and the render
  share it), `session` read from and saved to the session as `fyrqo:<id>` in the serialized form (each runtime reads
  the other's copy; the Rust runtime decodes the form, and a copy with what a Rust value can't hold starts from the
  defaults), `app` per process behind a lock (an action runs with the instance locked, as one JavaScript thread runs
  it whole), `browser` fresh per use. A render hands the same `fyrqo-state` bytes to the browser, after the shell in
  a stream as on the TS runtime. Async actions and `$queue`, `resource` and the other helpers in a setup, effects,
  `history`, an `app` store saved by a driver, `schema` on a `session` store, `provideStore` and the other `$`
  members are compile errors that name them, for now.
