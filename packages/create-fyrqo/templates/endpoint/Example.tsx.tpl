import { signal } from 'fyrqo'

export const head = { title: 'Typed API call' }

export default function Example() {
  const message = signal('')
  async function request() {
    try {
      const { greeting } = await import('../../lib/api.ts')
      message.value = (await greeting('{{base}}')).message
    } catch {
      message.value = 'The API is unavailable.'
    }
  }
  return (
    <>
      <h1>Try the API</h1>
      <button type="button" onClick={request}>Get a greeting</button>
      <p role="status">{message.value}</p>
    </>
  )
}
