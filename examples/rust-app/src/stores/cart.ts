import { computed, signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'

export interface Item {
  name: string
  qty: number
}

/** One cart per request (the default scope): the hook, the loader and the islands share it. */
export const cartStore = defineStore('cart', () => {
  const items = signal<Item[]>([])
  const note = signal('')
  const count = computed(() => items.value.reduce((n, i) => n + i.qty, 0))

  function add(name: string) {
    const found = items.value.find((i) => i.name === name)
    items.value = found
      ? items.value.map((i) => (i.name === name ? { ...i, qty: i.qty + 1 } : i))
      : [...items.value, { name, qty: 1 }]
    return count.value
  }

  function clear() {
    items.value = []
  }

  return {
    items,
    note,
    count,
    add,
    clear,
    get empty() {
      return count.value === 0
    },
  }
})
