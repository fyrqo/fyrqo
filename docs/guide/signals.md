---
title: Signals
description: Fine-grained reactivity with signal, computed, effect, batch and untrack. Glitch-free and push-pull.
section: Core concepts
order: 3
---

# Signals

Signals hold state. Anything that reads a signal (a computed value, an effect, a bit of JSX) updates automatically when the signal changes.

```ts
import { batch, computed, effect, signal, untrack } from 'fyrqo'

const price = signal(20)
const qty = signal(2)
const total = computed(() => price.value * qty.value)

effect(() => console.log(`total: ${total.value}`)) // total: 40

batch(() => {
  price.value = 25
  qty.value = 3
}) // effects run once: total: 75
```

| API | What it does |
| --- | --- |
| `signal(v, { equals })` | Writable value: `.value`, `.peek()`, `.update(fn)` |
| `computed(fn, { equals })` | Derived, lazy, cached value |
| `effect(fn)` | Runs now and after every change; returns a disposer. Register teardown with `onCleanup` |
| `batch(fn)` | Groups writes; effects run once, at the end |
| `untrack(fn)` | Reads without subscribing |
| `onCleanup(fn)` | Runs before the owner re-runs or is disposed |
| `onMount(fn)` | Runs after an island is in the document (browser only) |
| `createRoot(fn)` | A detached ownership scope you dispose yourself |
| `createContext` / `provide` / `useContext` | Values passed down the component tree |

## Why it's fast

Fyrqo uses a push-pull algorithm. A write marks the direct dependants *dirty* and everything further downstream *check*. Before anything re-runs, it asks its sources whether they actually changed:

- In a diamond (`a → b, c → d`), `d` runs once, never with half-updated inputs.
- If a computed value comes out the same (`count % 2` is still `1`), nothing downstream runs.

A computed that throws gives its error to whoever reads it, and runs again after something it read changes. A computed can't read itself: that throws, too. A computed only computes: write signals in an effect or an event handler, not in its function.

## Effects that write

What an effect writes doesn't run that same effect again. It runs everything else that reads the signal, and the next change from elsewhere runs the effect as usual.

```ts
const page = signal('/')
const views = signal(0)
const log = signal<string[]>([])

effect(() => {
  const path = page.value           // a new page runs it again
  views.update((n) => n + 1)        // adds to the value without subscribing to it
  log.value = [...log.peek(), path] // `peek`: a change of `log` from elsewhere doesn't run it either
})
```

Two effects can wake each other until their values agree. When they never do, they stop after 100 runs with an error that shows the start of their code.

## On the server

Computeds work the same while a page renders. One runs once however often the page reads it, and again only after something it read changed. A computed in a module or an `app` store that reads something of the request (a `request` or `session` store, a preference, the language) has its own value for each request, so no visitor sees another's.

In an endpoint, and in the guards, hooks, loaders and the action of a page, Fyrqo knows that only from what the computed reads of Fyrqo before its first `await`. So keep what belongs to a visitor in a `request` store. A shared computed that finds the visitor in an `AsyncLocalStorage` of your own gives the value of one visitor to the next.

An effect made while a page renders doesn't run there. An island's effects run in the browser.

## When a value counts as changed

A write that is equal to the value already there tells no one. Equal means `Object.is` by default, so `NaN` equals
`NaN` and `-0` doesn't equal `0`. `equals` changes that:

```ts
import { computed, signal } from 'fyrqo'
import { shallow } from 'fyrqo/store'

const list = signal([1], { equals: false }) // every write tells, for a value changed in place
list.value.push(2)
list.value = list.value

const tags = signal(['a'], { equals: shallow }) // a copy with the same items is the same
const user = signal({ id: 1, name: 'Ada' }, { equals: (a, b) => a.id === b.id })
const size = computed(() => ({ tens: Math.floor(list.value.length / 10) }), {
  equals: (a, b) => a.tens === b.tens,
})
```

`shallow` compares own keys or array items with `Object.is`; `deep` compares objects, arrays, dates, maps and sets
all the way down (objects in a set, or as keys of a map, in their order). Both come from `fyrqo/store`, so pages that don't compare by value don't load them. A computed's
`equals` is never called with its first value.

### Keeping what didn't change: `reconcile`

Data that arrives from outside (a fetch, a message) is a new object even when nothing in it changed, so every row that
reads it would render again. `reconcile(old, next)` gives back `next` with every part that equals the old value
replaced by the old object: equal data is the very same reference and updates nothing; one changed item gives a new
list in which only that item is new, so only its row renders.

```ts
import { reconcile } from 'fyrqo/store'

todos.value = reconcile(todos.peek(), await (await fetch('/api/todos')).json())
```

Array items are matched by `id` when every item has one (a reordered list keeps its objects), by position otherwise;
`{ key: 'slug' }` names another field. Items that share a key are matched by position, with a warning in
development. It looks into arrays, plain objects and dates; anything else (a class instance) is taken as it comes.

Stores do this for you with what arrives from outside: the server's snapshot, the saved copy and other tabs' changes.
So does `resource()` with each result. Pass `reconcile: false` to a store or a resource to write data as it comes, or
`reconcile: { key: 'slug' }` to match items by another field.

## Nested data

Two styles, chosen per value. Both make the smallest change, so only what reads the changed part updates.

### Plain signals: drafts and update helpers

`draft` turns a function that changes its argument into one that gives the next value, copy-on-write: what it
didn't touch is shared with the old value, and the old value is never changed (a frozen one works too).

```ts
import { signal } from 'fyrqo'
import { draft, merge, move, remove, setIn, upsert } from 'fyrqo/store'

const user = signal({ name: 'Ada', address: { city: 'London', zip: 'N1' }, tags: ['a'] })
const todos = signal([{ id: 1, title: 'Code', done: false }])

user.update(draft((d) => {
  d.address.city = 'Paris'
  d.tags.push('new')
}))
setIn(user, ['address', 'city'], 'Paris')            // one value at a path; a wrong key or type is a type error
merge(user, { address: { zip: 'W1' } })              // deep: undefined leaves a part, null sets it
merge(user, { tags: ['b'] }, { arrays: 'concat' })   // 'replace' (default) | 'concat' | 'byKey'
upsert(todos, { id: 2, title: 'Docs', done: true })  // change the item with that id (what it leaves out stays), or add it
remove(todos, (t) => t.done)                         // or by id: remove(todos, 2)
move(todos, 0, 3)                                    // reorder (indexes clamped to the list)
```

- A draft can return a new value instead, but not change the draft and return one (that throws). Writing what is
  already there changes nothing, so the same value comes back and nothing updates.
- Dates, maps and sets in a draft are copies: change them as usual, or put new ones in, made of parts of the draft
  (`d.byId = new Map(d.list.map((row) => [row.id, row]))`). A map's values are drafts too. The objects in a set are the
  ones of the old value: do not change them, put changed copies in their place.
- `merge` makes a missing object, copies only what differs (it ends with `reconcile`), and with
  `arrays: 'byKey'` merges items by `id` (or `key`). An array over an object, or the reverse, takes the partial's
  value, with a warning in development. For a partial update of one item, `merge(todos, [patch], { arrays: 'byKey' })`.
- Each helper is one write. Your own strategy is just a function: `signal.update((v) => myMerge(v, patch))`.

### `reactive`: write it as plain JavaScript

```ts
import { reactive } from 'fyrqo/store'

const user = reactive({ name: 'Ada', address: { city: 'London' }, tags: ['a'] })
user.address.city = 'Paris' // only what reads user.address.city updates
user.tags.push('b')         // what reads the length or the items
```

Each property is its own signal, made on its first read. Arrays track their items and length, and their methods
are one write each; `Map` and `Set` track by key and by size.

- **The state has its own copy.** What you put in is copied, so a constant never changes with the state:
  `reactive(EMPTY_FORM)` can start every form. A later change to your object doesn't reach the state either.
- **A row stays the same row.** What you read from the state and put back is not copied:
  `list.rows = list.rows.filter((r) => !r.done)`, a spread and a sort keep the objects. A selected row is still found with
  `===` or `indexOf`, and [`For`](/docs/control-flow#for) keeps its elements.
- As in plain JavaScript, one object put in twice is one row. For a new row each time, push a copy:
  `list.rows.push({ ...EMPTY_ROW })`.
- `set(user, value)` writes a whole value in and updates only what differs: `set(user, await load())`. Items with the
  same `id` (without ids: at the same place) are written into, so they stay the same objects.
- `toRaw(user)` gives the plain object behind it, to read or to pass on. Write through the state, not into that
  object: nothing updates, and an object you put in there isn't reactive.
- A store field can be a `reactive` object. It is saved, restored, synced, reset and undone whole, and its rows stay
  the same objects.

### `linked`: a value that starts again when its source changes

```ts
const open = computed(() => todos.value.filter((t) => !t.done))
const selected = linked<Todo[], Todo | undefined>(
  () => open.value,
  (list, previous) => list.find((t) => t.id === previous?.value?.id) ?? list[0],
)
selected.value = open.value[2] // sticks until `open` changes; then it is computed again, given the previous value
```

## onMount

```tsx
import { onMount } from 'fyrqo'

export function Clock() {
  let el!: HTMLTimeElement
  onMount(() => {
    const id = setInterval(() => (el.textContent = new Date().toLocaleTimeString()), 1000)
    return () => clearInterval(id) // cleanup when the island is removed
  })
  return <time ref={(e) => (el = e)} />
}
```

`onMount` runs with its component's owner. Effects and cleanup callbacks created inside it are disposed when the component leaves, and errors reach the nearest boundary. It never runs during server rendering, so it's the place for browser APIs such as `IntersectionObserver`, timers and `localStorage`. Its code may be in a file of its own: `onMount(mountMap)`. A build for Rust stops only where code of the server calls such a function.
