import type { Conn } from 'fyrqo/realtime'
import { error } from 'fyrqo/server'

// The URL chooses a Durable Object. The channel decides which rooms a connection may join.
export function join(conn: Conn) {
  if (conn.url.searchParams.get('room') === 'lobby') conn.join('lobby')
}

/** Relays a message to the room (each room is its own Durable Object on Cloudflare). */
export async function send(conn: Conn, msg: { room: string; text: string }) {
  if (msg.room !== 'lobby') throw error(403)
  conn.to(msg.room).emit('message', { from: conn.id, text: msg.text })
}
