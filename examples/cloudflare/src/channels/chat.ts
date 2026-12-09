import type { Conn } from 'fyrqo/realtime'

/** Relays a message to the room (each room is its own Durable Object on Cloudflare). */
export async function send(conn: Conn, msg: { room: string; text: string }) {
  conn.to(msg.room).emit('message', { from: conn.id, text: msg.text })
}
