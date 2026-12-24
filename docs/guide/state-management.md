---
title: State management
description: Global stores with defineStore and useStore. One instance per page in the browser, one per request on the server, shared by every island.
section: State
order: 1
---

# State management

Local state is just a `signal()` inside a component. When **several islands** need the same state, such as a cart badge in the header and an "Add to cart" button further down the page, define a **store**.

```ts title="src/stores/cart.ts"
import { computed, signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'

export interface Item { id: string; name: string; price: number; qty: number }

export const cartStore = defineStore('cart', () => {
  const items = signal<Item[]>([])
  const count = computed(() => items.value.reduce((n, i) => n + i.qty, 0))
  const total = computed(() => items.value.reduce((n, i) => n + i.qty * i.price, 0))

  function add(item: Omit<Item, 'qty'>) {
    const found = items.value.find((i) => i.id === item.id)
    items.value = found
      ? items.value.map((i) => (i === found ? { ...i, qty: i.qty + 1 } : i))
      : [...items.value, { ...item, qty: 1 }]
  }

  return { items, count, total, add }
})
```

Use it from any component:

```tsx
import { useStore } from 'fyrqo/store'
import { cartStore } from '../stores/cart.ts'

export function CartBadge() {
  const cart = useStore(cartStore)
  return <span class="badge">{cart.count.value}</span>
}

export function AddToCart(props: { id: string; name: string; price: number }) {
  const cart = useStore(cartStore)
  return <button onClick={() => cart.add(props)}>Add to cart</button>
}
```

Both components are islands, because they call `useStore`. They load independently, but **share one instance**: clicking the button updates the badge.

## Where instances live

| Environment | Instance |
| --- | --- |
| Browser | One per page, shared by every island and module |
| Server, in a request | One per request (the default `scope`): the same in hooks, guards, loaders, actions, endpoints and rendering. State **never leaks between users** |
| Server, outside any request | A fresh instance per `useStore` call (a script, a test) |

That's why `defineStore` takes a *setup function* instead of an object: it can run once per request on the server.

An `effect` in a store ends with the request too: once the answer is sent, its late parts included, and the work given to `ctx.defer` is done. An endpoint that answers with anything other than JSON (a text, a file, a stream) ends it itself, with the store's `$dispose()`: the server cannot see when such a body is done.

### Scopes on the server

`scope` decides which instance `useStore` gets on the server. In the browser every scope is the page's one instance.

```ts
defineStore('cart', setup)                                    // 'request' (default)
defineStore('wizard', setup, { scope: 'session' })            // per visitor, kept in their session
defineStore('flags', setup, { scope: 'app', handoff: false }) // one per server, shared by all requests
defineStore('drawer', setup, { scope: 'browser' })            // none: the server renders the defaults
```

| Scope | One instance per | Sent to the browser | Typical use |
| --- | --- | --- | --- |
| `request` | Request | Yes, when a page with islands uses it in rendering | Data assembled for this response |
| `session` | [Session](/docs/sessions): loaded from it on first use, saved to it when the response is ready, if it changed | Yes, as `request` | Per-visitor state kept on the server; multi-step flows with `store: 'kv'` |
| `app` | Server (all its workers) or isolate, shared by every request and user | Only the fields `handoff` names | Caches, feature flags, configuration loaded at start |
| `browser` | None on the server | No | State that only means something in the browser |

- **`handoff`** says what goes to the browser, for any scope: `true`, `false`, or a list of fields, so server-only fields (a token, an internal id) never reach the HTML. An `app` store is shared by every user, so it sends nothing unless `handoff` lists fields; development warns when a page uses one without it.
- **A `session` store** is kept in the session under `fyrqo:<id>`, wherever the [session store](/docs/sessions) keeps its data. In the default cookie it shares about 2,900 letters with the rest of the session, and a request that writes more fails: keep what a visitor types on the server, with `sessions({ store: 'kv' })`. An action that changes it and redirects has saved it. When the session ends or expires it starts from the defaults again. Changes made while a page streams after its first bytes aren't saved: make them in a loader or an action. Without `session` in the config it lives for the request, and development says so.
- **An `app` store with `persist`** is saved on the server to the `storage` driver you give it (`persist: { storage: myDriver }`, any [`StorageDriver`](/docs/persistence#custom-drivers)); without one it lives in memory and a restart starts it from `setup`. It is one copy per server or isolate: on Cloudflare Workers, each isolate has its own, and three servers have three copies.
- **An `app` store belongs to no request,** also when a page is the first to use it. Its computeds, effects and subscribers go on for every request after that. Its `setup` and its effects have no visitor: `useStore` of a `request` or `session` store gives a fresh instance there. A computed may read one, and then has a value for each request.
- **Concurrent requests:** a signal write is synchronous, so one update can't interleave with another. For an `await` between reading and writing, `$queue(async () => …)` runs such steps on one instance one at a time, in order; a step that throws rejects its own promise and the next still runs.
- **`routes`** is checked on the server too, against the request's path.

The request's instance follows it across `await` through AsyncLocalStorage (Bun, Node, Deno, and Cloudflare with `nodejs_compat`). Where the runtime has none, a hook or loader sees it only until its first `await`.

### Across server instances

**The workers of one server share it.** A TypeScript server starts one process per core ([`server.workers`](/docs/deployment#capacity)), and Fyrqo keeps every `app` store the same in all of them: a feature flag that is switched in one is switched in all, a few milliseconds later. A store that changes all the time is sent every 50 milliseconds. The rules for changes made at once are those [below](#how-changes-travel). There is nothing to set. What stays in its worker:

- a store with `sync: false`: for something each worker keeps for itself, such as what it has loaded, its own statistics or a lock;
- a field with a value that only this process has (a function, a connection, an instance of a class of yours or of a package) or a change larger than 64 KB. The server says so once, naming the field. `sync: true` sends any size, and of an instance what its `toJSON` writes;
- a store with a key, once 1,000 others have changed after it: a worker that uses it for the first time then starts it from `setup`.

**It is no place to count.** Each worker adds to the number it knows, and the later number wins: with visitors on several workers most of what they add is lost, also when no two come at the same moment. Count in your database, or with `sync: false` in each worker for itself.

**Several servers, isolates, or processes that something else starts** (PM2, for example) each have their own copy. With `sync: true`, all of them keep it in step through a pub/sub broker the app brings: each change is published, and changes from the other instances are applied.

```ts
defineStore('flags', setup, { scope: 'app', sync: true, handoff: false })
```

The broker is `drivers.pubsub` in `src/hooks.ts`: any object with `publish(topic, message)`, `subscribe(topic, handler)` (returning the unsubscribe) and, optionally, `close()` for your own shutdown code. Fyrqo ships no broker client: Redis, Valkey, NATS or Postgres `LISTEN`/`NOTIFY` are your choice and your dependency. For example, with your own Redis client:

```ts
// src/hooks.ts
import { createClient } from 'redis'
import type { Drivers, PubSub } from 'fyrqo/server'

function redisPubSub(url: string): PubSub {
  // Without an `error` listener, a lost connection ends the server. With one, the client connects again by itself.
  const onError = (e: unknown) => console.error('[redis]', e)
  const pub = createClient({ url }).on('error', onError)
  const sub = pub.duplicate().on('error', onError) // a duplicate starts without listeners
  const ready = Promise.all([pub.connect(), sub.connect()])
  return {
    async publish(topic, message) {
      await ready
      await pub.publish(topic, message)
    },
    subscribe(topic, handler) {
      const on = ready.then(() => sub.subscribe(topic, handler))
      return () => void on.then(() => sub.unsubscribe(topic, handler))
    },
    async close() {
      await Promise.all([pub.quit(), sub.quit()])
    },
  }
}

export const drivers = { pubsub: ({ env }) => redisPubSub(String(env.REDIS_URL)) } satisfies Drivers
```

`memoryPubSub()` from `fyrqo/server` is the in-process one, for one instance and for tests; `pubsubConformance` from `fyrqo/test/drivers` checks an adapter of yours behaves as it does (`for (const c of pubsubConformance(() => mine)) test(c.name, c.run)`).

#### How changes travel

- **Messages are text**, JSON with the changed fields in the [serialized form](#server-browser-handoff), so a `Date` or a `Map` arrives as one. Only the fields a change touched travel. A store `id` (with `:<key>` for a keyed instance) is its topic, `fyrqo:store:<id>`; if your broker serves other apps too, prefix the topics in your adapter.
- **Of two changes to one field, the later wins, on every instance.** A change carries a time (later than every change its instance has seen) and the instance's id, which decides a tie. A change made after another arrived is later than it, so it wins everywhere; two made at once end the same on every instance, whatever order the messages arrive in. Fields are decided one by one.
- **No echo:** an instance ignores its own messages, and a change that arrived is not published again.
- **Versions:** an instance takes changes of its own `persist.version` only, so during a deploy the previous release's shape is not applied.
- **`$queue` stays per instance:** it orders the steps of one instance, and two instances may each run one at the same time. A read-modify-write that must be one across instances belongs in your database.
- **A new instance starts from `setup`** (or its `persist` copy) and hears the changes made after it subscribed. (A new worker of the same server begins with what the others have.) For state every instance must start from, pair `sync` with `persist` on a shared driver.
- **Without `drivers.pubsub`**, a store with `sync: true` warns once and only the workers of one server share it; `sync` on a store that isn't `app` warns and does nothing.
- On the Rust runtime the same: `App::builder().pubsub(Arc::new(MyBroker))` takes any `fyrqo::pubsub::PubSub`, `fyrqo::pubsub::MemoryPubSub` is the in-process one, and the messages are the same bytes, so TS and Rust instances can share a broker. [Channels](/docs/realtime#across-instances) use the same broker for their rooms.

### Stores on the Rust runtime

With the [Rust backend](/docs/rust-backend), a store written in portable TS compiles to Rust with the same scopes, and a page that uses one renders the same HTML and hands the browser the same bytes of `fyrqo-state` as on the TS runtime.

| Scope | On the Rust runtime |
| --- | --- |
| `request` | One instance per request, shared by its hooks, guards, loaders, actions, endpoints and render |
| `session` | Read from and saved to the session under `fyrqo:<id>`, in the same form: a session written by one runtime reads on the other |
| `app` | One per server process, behind a lock: an action runs with the instance locked, so two requests can't interleave inside it (on Workers, one per isolate) |
| `browser` | A fresh instance per use, never handed off |

What compiles:

- in the setup: `const` signals (`signal(value)`), computeds (`computed(() => …)`), plain values, and functions (actions), then `return { … }`, where getters (`get total() { … }`) and members written in place (`count: signal(0)`, `add(x) { … }`) work too;
- actions that read and write the store's signals (`items.value = …`, `n.value++`, `+=`), call its computeds and its other actions, and return a value; `batch(fn)` and `untrack(fn)` run `fn` where they are;
- where it is used: `const cart = useStore(def)` or `useStore(def, { key })` in a component, a loader, an action, an endpoint or a hook; then `cart.field.value` (and `.peek()`), `cart.field.value = v`, computeds, getters, plain values, actions, `$id`, `$snapshot()`, `$patch()` and `$reset()`;
- the options `scope`, `handoff`, `reconcile`, `guard`, `writable`, `persist` (saving is the browser's), `sync` ([across instances](#across-server-instances)), and `routes`, which the Rust runtime does not check.

Not yet, each a compile error that names it and points to `portable: false` (the TS runtime only): async actions and `$queue`, `resource`, `reactive`, `linked` and other helpers in a setup, effects in a setup, `history`, an `app` store saved by a `persist.storage` driver, `schema` on a `session` store, `provideStore`, and every other `$` member. A `session` copy holding what a Rust value can't (a `Date`, a `Map`, a `Set`) starts the store from its defaults on the Rust runtime.

## Server → browser handoff

When a store is used while a page with islands renders on the server, its writable signals (those `handoff` allows) are serialized into the page:

```html
<script type="application/json" id="fyrqo-state">[{"cart":1},{"items":2},[…]]</script>
```

When the store is created in the browser, it starts from those values, so the islands render exactly what the server sent. Only signals are serialized: computed values and functions are rebuilt by `setup`.

A page made for every visitor (`prerender`, `revalidate`) marks its script with `data-everybody`. A field that is still as `setup` makes it says nothing there: the visitor's own state is used, the saved copy or what the store holds since the page before.

The form keeps what JSON loses: `Date`, `Map`, `Set`, `BigInt`, `URL`, `RegExp`, `undefined`, `NaN`, `±Infinity`, `-0`, and an object used in two places (or inside itself) stays one object. A field it can't keep (a function, a class instance without `toJSON`) is an error that says where: `a function can't be serialized at .cart.onPay`. Nothing is dropped without a word. Saved copies use the same form (see [persistence](/docs/persistence)); both runtimes write it byte for byte the same.

The server's values, a saved copy and other tabs' changes are [reconciled](/docs/signals#keeping-what-didnt-change-reconcile) into the store: what equals the current value keeps its object, so nothing renders again for it.

## The store API

`useStore` returns your setup's object plus a few `$` helpers:

| Member | What it does |
| --- | --- |
| `$id` | The store id |
| `$snapshot()` | Plain values of all writable signals |
| `$patch(data)` | Set several signals in one batch |
| `$reset(fields?)` | Back to the values `setup` created (all fields, or these) |
| `$revert(fields?)` | Back to the baseline (all fields, or these) |
| `$commit(saved?)` | The current state becomes the baseline, or the state that was saved |
| `$dirty` | Signal: anything differs from the baseline, compared all the way down |
| `$isDirty(field)`, `$changes()` | One field; or what differs, by path: `{ 'address.city': { from, to } }` |
| `$subscribe(fn, { fields? })` | Calls `fn(state, changes)` after each change, outside components; returns the unsubscribe |
| `$undo()`, `$redo()`, `$canUndo`, `$canRedo`, `$batch(fn)` | With [`history()`](#undo-and-redo-history) |
| `$dispose()` | Ends this instance (see [instances](#an-instance-per-key)) |
| `$queue(step)` | Runs async steps on this instance one at a time (see [scopes](#scopes-on-the-server)) |
| `$ready` | Promise that resolves once persisted data is loaded, and an async `schema` has checked it |
| `$hydrated` | Signal: `true` once persisted data has been applied. On the server, `false` for a copy only the browser can read later (IndexedDB, your own driver) |

```ts
const cart = useStore(cartStore)
cart.$patch({ items: [] })
await cart.$ready
```

These members know the fields of your store and what each holds: `cart.$snapshot().items` is typed, and `cart.$patch({ itmes: [] })` is a type error. For functions of your own, `StoreData<T>` is the type of a snapshot and `StorePatch<T>` that of a patch. Data without a type, such as the answer of an API, can have other names in it: `$patch` leaves them out, and development names them in the console.

## Defaults, baseline and unsaved changes

A store knows two starting points. The **defaults** are what `setup` returns; `$reset()` goes back to them ("clear filters", sign-out). The **baseline** is the last state known to be saved: the server's snapshot or the saved copy when the store starts, then whatever `$commit()` marks. `$revert()` goes back to it ("discard changes"), and `$dirty` says whether anything differs from it.

```ts
const settings = useStore(settingsStore)

settings.$dirty.value            // false: as loaded
settings.email.value = 'new@example.com'
settings.$changes()              // { email: { from: 'old@example.com', to: 'new@example.com' } }
```

**Saving.** Keep what you send and give it to `$commit()` when the server has said yes. What the visitor types while the request runs then stays unsaved: `$dirty` is true, and the guard below still asks. When the request fails, commit nothing.

```ts
async function save(): Promise<void> {
  const sent = settings.$snapshot()
  const { ok } = await fetch('/api/settings', { method: 'PUT', body: JSON.stringify(sent) })
  if (!ok) throw new Error('Not saved')
  settings.$commit(sent)         // saved: this is the baseline now
}
```

`$commit()` without an argument takes the state of that moment. Give it some of the fields and only their baseline moves.

With client navigation a store goes on from page to page, and the server's snapshot comes with each page. When the server says something else about a field than it said before, the field and its baseline take that. A field that differs from its baseline is the visitor's, and stays as it is until you save it or give it up. Of a saved store, [`persist.source`](/docs/persistence#whose-state-a-store-starts-from-persistsource) says who decides.

Equal data never counts as a change: an object replaced by an equal copy, or reconciled data from the server, leaves `$dirty` false. A saved copy that arrives later sets the baseline of the fields it brings. What was changed before it arrived stays a change, and a `$commit()` made before keeps its baseline.

**Asking before leaving.** With `guard: 'dirty'`, a store that has unsaved changes asks before the page is left: a client navigation (refused, it is cancelled) and a reload or a closed tab (the browser's own question). `guard: { message }` words the question a client navigation asks; a function is read each time, for a translated message.

```ts
export const settingsStore = defineStore('settings', setup, {
  guard: { message: 'Leave without saving your settings?' },
})
```

**Checking what arrives.** `schema` takes any [Standard Schema](https://standardschema.dev) (`s.object(…)`, Zod, Valibot, ArkType…) and checks data that comes from outside: the server's snapshot, the saved copy and other tabs' changes. What it rejects is dropped and the store keeps what it has (development shows why in the console); what it accepts is what it parsed to. A part (a copy saved with `pick`, another tab's change) is checked as part of the whole store.

Write the schema for what the store may hold at any moment, a half-filled form included. With a rule of the finished form in it (`s.string().email()`), one unfinished field makes it reject the whole saved draft, and what other tabs change. Check such rules when the form is sent.

A schema may answer with a promise. `$ready` then waits for it, a field changed in the meantime keeps its change, and nothing is saved before the saved copy is checked. On the server, wait for `$ready` before you read or change a `session` store that has one.

**Watching from outside components.** `$subscribe((state, changes) => …, { fields })` is for analytics, logging and code that isn't reactive. `select(store, (s) => s.items.value.length)` is a computed that updates only when its result changes (pass `{ equals }` to compare otherwise).

## Undo and redo: `history()`

```ts
import { signal } from 'fyrqo'
import { defineStore, history, useStore } from 'fyrqo/store'

export const editor = defineStore(
  'editor',
  () => ({ title: signal(''), tags: signal<string[]>([]) }),
  { history: history({ limit: 50, groupMs: 300 }) },
)

const doc = useStore(editor)
doc.$undo()
doc.$redo()
doc.$canUndo.value
doc.$batch(() => { doc.title.value = 'New'; doc.tags.value = [] })   // one step
```

Changes less than `groupMs` apart are one step, as typing a word is; `$batch(fn)` makes one step of anything. `fields` limits which fields are undone, and `limit` how many steps are kept (the oldest goes first). `$reset()` and `$revert()` are steps of their own, `$commit()` keeps the history, and a `reactive` field is undone whole, with its rows the same objects as before. A step goes back over the fields it changed and no others. What arrives from the saved copy, the server or another tab is no step. History lives in memory only. It's a function, not an option object, so a page whose stores have no history doesn't load it.

## Who can change a store

The store's own code decides: what `setup` returns is its API. Return fields read-only and the functions allowed to change them, and set `writable: false` so `$patch`, `$reset` and `$revert` leave its type:

```ts
import { signal } from 'fyrqo'
import { defineStore, readonly, upsert, useStore } from 'fyrqo/store'

export const tagStore = defineStore('tags', () => {
  const tags = signal([{ id: 'new', label: 'New' }])
  const add = (tag: { id: string; label: string }) => upsert(tags, tag, { key: 'id' })
  return { tags: readonly(tags), add }
}, { writable: false })

const store = useStore(tagStore)
store.add({ id: 'sale', label: 'Sale' })
// @ts-expect-error: `tags` is read-only
store.tags.value = []
// @ts-expect-error: `writable: false` takes `$patch` away
store.$patch({})
```

`readonly(signal)` is the same signal typed `ReadonlySignal`; it costs nothing at run time. Saving, other tabs and the server's data still apply to a read-only store.

**Only on some routes.** `routes: ['/checkout', '/checkout/*']` (matched like header rules: a path exactly, or everything under a path ending in `*`) keeps the state while the page is on them. Leaving them by client navigation ends the instance and clears its saved copy, so a checkout wizard starts clean next time. In development, using the store elsewhere is an error naming the store and the path; production builds leave the check out.

**Only in part of the page.** `provideStore(def, () => children)` in a component gives the components below it an instance of their own, and `useStore(def)` inside gets it (the nearest provider wins). It lives with that provider: it starts from `setup`, isn't saved and ends with it; pass `{ key }` to provide a keyed instance instead. Context reaches the components of one island, and the whole page on the server, not another island: across islands, use a key.

> [!WARNING]
> None of this keeps data from the person using the browser: devtools can read any store. Protect data on the server: [guards](/docs/sessions#guards) on routes, loaders that send only what the user may see, and [server-only code](/docs/server-and-browser-code#server-only-modules).

## An instance per key

Stores are global by default: one per page, one per request on the server. `useStore(def, { key })` gives an instance of its own per key, for two editors side by side or a list of widgets. Its `$id` is `<id>:<key>`, and a persisted one is saved under its own key (`fyrqo:<id>:<key>`). `$dispose()` ends an instance: what is waiting for its write is saved, then its effects, saving and cross-tab sync stop, later writes to it (a request answering late) are dropped, and the next `useStore` with that key makes a new one.

In development every store of the page is listed on `globalThis.__FYRQO_STORES__`, for devtools; production builds leave this out.

> [!TIP]
> Keep stores in `src/stores/`. Rather than one giant store, prefer one store per domain (cart, session, preferences). Unused stores ship no code.

A setting that changes how the whole page looks (text size, density) is not store state: declare it with [`preference()`](/docs/persistence#reader-preferences-preference), and the server renders it into the first HTML, so it never flashes.

Next: [Persistence & sync](/docs/persistence) saves stores to localStorage or IndexedDB and syncs them across tabs.
