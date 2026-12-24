import { s } from 'fyrqo/openapi'
import { type Conn, channel } from 'fyrqo/realtime'

/** A channel that serves each visitor so much and no more: `onError` or the call has the 429. */
export const contract = channel({
  client: { say: s.string() },
  rpc: { ask: { input: s.string(), output: s.string() } },
})

/** Messages of one visitor in an hour, over all their connections. */
export const rateLimit = { limit: 3, window: 3600 }

/** Connections of one visitor that are open at once. */
export const connections = { limit: 2 }

export async function ask(_conn: Conn, question: string) {
  return `You asked: ${question}`
}

export async function say(conn: Conn, text: string) {
  conn.set(text)
}
