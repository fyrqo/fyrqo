import { s } from 'fyrqo/openapi'
import { type Conn, channel } from 'fyrqo/realtime'
import { error } from 'fyrqo/server'

/** A help desk: the server tells its visitors what is new (`src/routes/api/desk`), and ends their connections. */
export const contract = channel({
  client: { signOut: s.string().optional() },
  server: { note: s.string() },
  rpc: { ask: { input: s.string(), output: s.string() } },
})

export async function join(conn: Conn<typeof contract>) {
  conn.join('desk')
}

export async function ask(_conn: Conn, question: string) {
  return `You asked: ${question}`
}

/** The client gets the reason in `onError`, and does not connect again by itself. */
export async function signOut(conn: Conn<typeof contract>) {
  conn.close(error(401, 'Signed out'))
}

export async function leave(conn: Conn<typeof contract>) {
  conn.to('desk').emit('note', `${conn.presence('desk').length} at the desk`)
}
