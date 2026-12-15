import { signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'

/**
 * One per server process, shared by every request (`scope: 'app'`): behind a lock on the Rust runtime. Only `views`
 * goes to the browser; `since` stays on the server.
 */
export const visitsStore = defineStore(
  'visits',
  () => {
    const views = signal(0)
    const since = signal('start')
    function hit() {
      views.value++
      return views.value
    }
    return { views, since, hit }
  },
  { scope: 'app', handoff: ['views'] },
)
