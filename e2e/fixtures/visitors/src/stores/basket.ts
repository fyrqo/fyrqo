import { signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'

/** One per request: a hook, the loader and the late part of the page put the guest's name in. */
export const basketStore = defineStore('basket', () => {
  const names = signal<string[]>([])
  function add(name: string) {
    names.value = [...names.value, name]
  }
  return { names, add }
})
