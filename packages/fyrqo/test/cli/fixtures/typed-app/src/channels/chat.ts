import { s } from 'fyrqo/openapi'
import { type Conn, channel } from 'fyrqo/realtime'

export const contract = channel({
  client: { send: s.object({ text: s.string() }) },
  server: { message: s.object({ from: s.string(), text: s.string() }) },
})

export function send(conn: Conn<typeof contract>, { text }: { text: string }) {
  conn.broadcast('message', { from: conn.id, text })
}
