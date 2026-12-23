import { signal } from 'fyrqo'
import { defineStore, useStore } from 'fyrqo/store'

export const cartStore = defineStore('cart', () => ({ items: signal<string[]>([]) }), { persist: true })

export const useCart = () => useStore(cartStore)
