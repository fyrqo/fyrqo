import { signal } from 'fyrqo'
import { createClient } from 'fyrqo/client'
import { dropPrefetched } from 'fyrqo/navigation'

/** Votes with the typed client, and with a request of its own. */
export function Vote() {
  const sent = signal('')
  const withClient = async () => {
    await createClient().post('/api/votes')
    sent.value = 'client'
  }
  const withFetch = async () => {
    await fetch('/api/votes', { method: 'POST' })
    dropPrefetched()
    sent.value = 'fetch'
  }
  return (
    <p data-sent={sent.value} class="vote">
      <button type="button" name="client" onClick={withClient}>
        Vote
      </button>
      <button type="button" name="fetch" onClick={withFetch}>
        Vote as well
      </button>
    </p>
  )
}
