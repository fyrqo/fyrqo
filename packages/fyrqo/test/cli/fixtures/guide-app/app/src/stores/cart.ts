import { computed, signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'

export interface Item {
  id: string
  name: string
  price: number
  qty: number
}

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
