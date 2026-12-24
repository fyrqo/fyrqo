import { s } from 'fyrqo/openapi'
import { type Conn, channel } from 'fyrqo/realtime'
import { error, type RequestContext } from 'fyrqo/server'

const Message = s.object({ room: s.string(), from: s.string(), text: s.string() })

/** The typed contract: islands use `connect('chat')` (typed from `.fyrqo/types/routes.d.ts`). */
export const contract = channel({
  client: {
    send: s.object({ room: s.string().min(1).max(40), text: s.string().min(1).max(500) }),
    signal: s.object({ to: s.string(), data: s.unknown() }),
  },
  server: { message: Message, presence: s.array(s.unknown()), signal: s.unknown() },
  rpc: { history: { input: s.object({ room: s.string() }).optional(), output: s.array(Message) } },
})

let messages: { room: string; from: string; text: string }[] = []

/**
 * Runs when a connection opens, after src/hooks.ts's `before` (RFC 0019 §6): it refuses one (`?gate=closed`) before
 * `join` runs, or adds to the connection's `locals`. `bun run e2e:rust` compares both runtimes.
 */
async function gate(ctx: RequestContext) {
  if (ctx.url.searchParams.get('gate') === 'closed') throw error(401, 'The gate is closed')
  return { locals: { gate: ctx.route.id } }
}

export const before = [gate]

/**
 * Runs when a connection opens (after hooks.ts); an `error(401)` refuses it, thrown or returned. `conn.url` is the
 * address it was opened with: `connect('chat', { room: 'hall' })` adds `?room=hall`.
 */
export async function join(conn: Conn<typeof contract>) {
  const blocked = conn.url.searchParams.get('blocked')
  if (blocked === '1') throw error(403, 'Not allowed here')
  if (blocked === 'returned') return error(403, 'Not allowed here')
  const asked = conn.url.searchParams.get('room')
  conn.set({ id: conn.id, gate: conn.locals.gate, asked, host: conn.url.host })
  conn.join('lobby')
  conn.to('lobby').emit('presence', conn.presence('lobby'))
}

export async function send(conn: Conn<typeof contract>, msg: { room: string; text: string }) {
  const message = { room: msg.room, from: conn.id, text: msg.text }
  messages = [...messages, message].slice(-50)
  conn.to('lobby').emit('message', message)
}

/** The messages of one room, or of all. */
export async function history(_conn: Conn, input?: { room: string }) {
  return messages.filter((m) => !input || m.room === input.room)
}

/** WebRTC signalling: relays offers, answers and ICE candidates between two connections. */
export async function signal(conn: Conn<typeof contract>, msg: { to: string; data: unknown }) {
  conn.to(`conn:${msg.to}`).emit('signal', { from: conn.id, data: msg.data })
}

export async function leave(conn: Conn<typeof contract>) {
  conn.to('lobby').emit('presence', conn.presence('lobby'))
}
