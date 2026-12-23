import { signal } from 'fyrqo'
import { defineStore, history } from 'fyrqo/store'

/** Per tab: no channel tells one page of it what another saved. */
export const wizard = defineStore('wizard', () => ({ name: signal(''), city: signal('') }), {
  persist: { storage: 'session' },
})

export const cart = defineStore(
  'cart',
  () => {
    const items = signal<{ id: number }[]>([])
    return { items, add: () => items.update((all) => [...all, { id: all.length + 1 }]) }
  },
  { persist: true },
)

export const note = defineStore('note', () => ({ text: signal('') }), {
  persist: { storage: 'indexeddb' },
  history: history({ groupMs: 0 }),
})
