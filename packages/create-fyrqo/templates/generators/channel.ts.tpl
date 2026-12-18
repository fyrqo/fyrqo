import { s } from 'fyrqo/openapi'
import { channel, type Conn } from 'fyrqo/realtime'

export const contract = channel({
  client: { send: s.string().min(1).max(500) },
  server: { message: s.string() },
})

export function send(conn: Conn, message: string) {
  conn.emit('message', message)
}
