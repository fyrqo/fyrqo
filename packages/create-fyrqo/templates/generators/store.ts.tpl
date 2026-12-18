import { signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'

export const {{name}}Store = defineStore('{{name}}', () => {
  const count = signal(0)
  return { count }
})
