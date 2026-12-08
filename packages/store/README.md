# @fyrqo/store

Global state for Fyrqo, also available as `fyrqo/store`.

- **Global.** One store instance per page, shared by every island.
- **Request-safe on the server.** Each request renders with its own instance, and its state is serialized to the client.
- **Persisted.** `localStorage`, `sessionStorage`, IndexedDB, memory or a custom driver, with versions and migrations.
- **Synced.** Other tabs update live through BroadcastChannel.
- **Helpers.** `persisted()` for single values, `searchParam()` for URL state, and `resource()` for async data with a cache.

```ts
import { computed, signal } from 'fyrqo'
import { defineStore, useStore } from 'fyrqo/store'

export const cart = defineStore('cart', () => {
  const items = signal<string[]>([])
  const count = computed(() => items.value.length)
  return { items, count, add: (item: string) => (items.value = [...items.value, item]) }
}, { persist: { storage: 'indexeddb' } })

// In any component:
const { count, add } = useStore(cart)
```

Docs: https://fyrqo.com/docs/state-management
