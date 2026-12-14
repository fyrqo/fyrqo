import { signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'

export const cartStore = defineStore('cart', () => ({ items: signal<string[]>([]) }), { persist: true })
