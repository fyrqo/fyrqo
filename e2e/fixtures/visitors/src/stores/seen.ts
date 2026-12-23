import { signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'

/** Kept in the visitor's session: who this browser was so far. */
export const seenStore = defineStore(
  'seen',
  () => {
    const last = signal('nobody')
    return { last }
  },
  { scope: 'session' },
)
