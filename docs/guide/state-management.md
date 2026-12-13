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
| Server render | One per request. State **never leaks between users** |
| Server, outside a render | A fresh instance per `useStore` call |

That's why `defineStore` takes a *setup function* instead of an object: it can run once per request on the server.

## Server → browser handoff

When a store is used during server rendering, its writable signals are serialized into the page:

```html
<script type="application/json" id="fyrqo-state">[{"cart":1},{"items":2},[…]]</script>
```

When the store is created in the browser, it starts from those values, so the islands render exactly what the server sent. Only signals are serialized: computed values and functions are rebuilt by `setup`.

The form keeps what JSON loses: `Date`, `Map`, `Set`, `BigInt`, `URL`, `RegExp`, `undefined`, `NaN`, `±Infinity`, `-0`, and an object used in two places (or inside itself) stays one object. A field it can't keep (a function, a class instance without `toJSON`) is an error that says where: `a function can't be serialized at .cart.onPay`. Nothing is dropped without a word. Saved copies use the same form (see [persistence](/docs/persistence)); both runtimes write it byte for byte the same.

The server's values, a saved copy and other tabs' changes are [reconciled](/docs/signals#keeping-what-didnt-change-reconcile) into the store: what equals the current value keeps its object, so nothing renders again for it.

## The store API

`useStore` returns your setup's object plus a few `$` helpers:

| Member | What it does |
| --- | --- |
| `$id` | The store id |
| `$snapshot()` | Plain values of all writable signals |
| `$patch(data)` | Set several signals in one batch |
| `$reset()` | Restore the initial values |
| `$ready` | Promise that resolves once persisted data is loaded |
| `$hydrated` | Signal: `true` once persisted data has been applied |

```ts
const cart = useStore(cartStore)
cart.$patch({ items: [] })
await cart.$ready
```

> [!TIP]
> Keep stores in `src/stores/`. Rather than one giant store, prefer one store per domain (cart, session, preferences). Unused stores ship no code.

A setting that changes how the whole page looks (text size, density) is not store state: declare it with [`preference()`](/docs/persistence#reader-preferences-preference), and the server renders it into the first HTML, so it never flashes.

Next: [Persistence & sync](/docs/persistence) saves stores to localStorage or IndexedDB and syncs them across tabs.
