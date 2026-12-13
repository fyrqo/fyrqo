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

## When a value counts as changed

A write that is equal to the value already there tells no one. Equal means `Object.is` by default, so `NaN` equals
`NaN` and `-0` doesn't equal `0`. `equals` changes that:

```ts
import { shallow } from 'fyrqo/store'

const list = signal([1], { equals: false }) // every write tells, for a value changed in place
list.value.push(2)
list.value = list.value

const tags = signal(['a'], { equals: shallow }) // a copy with the same items is the same
const user = signal(u, { equals: (a, b) => a.id === b.id })
const page = computed(() => ({ n: Math.floor(index.value / 10) }), { equals: (a, b) => a.n === b.n })
```

`shallow` compares own keys or array items with `Object.is`; `deep` compares objects, arrays, dates, maps and sets
all the way down. Both come from `fyrqo/store`, so pages that don't compare by value don't load them. A computed's
`equals` is never called with its first value.

### Keeping what didn't change: `reconcile`

Data that arrives from outside (a fetch, a message) is a new object even when nothing in it changed, so every row that
reads it would render again. `reconcile(old, next)` gives back `next` with every part that equals the old value
replaced by the old object: equal data is the very same reference and updates nothing; one changed item gives a new
list in which only that item is new, so only its row renders.

```ts
import { reconcile } from 'fyrqo/store'

orders.value = reconcile(orders.peek(), await (await fetch('/api/orders')).json())
```

Array items are matched by `id` when every item has one (a reordered list keeps its objects), by position otherwise;
`{ key: 'slug' }` names another field. Items that share a key are matched by position, with a warning in
development. It looks into arrays, plain objects and dates; anything else (a class instance) is taken as it comes.

Stores do this for you with what arrives from outside: the server's snapshot, the saved copy and other tabs' changes.
So does `resource()` with each result. Pass `reconcile: false` to a store or a resource to write data as it comes, or
`reconcile: { key: 'slug' }` to match items by another field.

## onMount

```tsx
import { onMount } from 'fyrqo'

export function Clock() {
  let el!: HTMLTimeElement
  onMount(() => {
    const id = setInterval(() => (el.textContent = new Date().toLocaleTimeString()), 1000)
    return () => clearInterval(id) // cleanup when the island is removed
  })
  return <time ref={(e) => (el = e as HTMLTimeElement)} />
}
```

`onMount` never runs during server rendering, so it's the place for browser APIs such as `IntersectionObserver`, timers and `localStorage`.
