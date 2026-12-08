# @fyrqo/realtime

Typed realtime channels for Fyrqo, also available as `fyrqo/realtime`. Declare a channel once; the server handlers and the browser client share its types.
- **Messages:** typed events both ways and RPC with replies; every incoming message is validated.
- **Groups:** rooms and presence.
- **Transports:** WebSocket, with SSE as the fallback, and WebRTC signalling.
- **Connections:** reconnect with backoff, and auth through `hooks.ts`.
- **Runtimes:** the same contract on the TS and Rust runtimes.

```ts
// src/channels/chat.ts
import { s } from 'fyrqo/openapi'
import { type Conn, channel } from 'fyrqo/realtime'

export const contract = channel({
  client: { send: s.object({ room: s.string(), text: s.string().min(1).max(500) }) },
  server: { message: s.object({ from: s.string(), text: s.string() }) },
})

export async function join(conn: Conn) {
  conn.join('lobby')
}

export async function send(conn: Conn, msg: { room: string; text: string }) {
  conn.to(msg.room).emit('message', { from: conn.id, text: msg.text })
}
```

```ts
// an island
import { connect } from 'fyrqo/realtime'
import type { contract } from '../channels/chat.ts'

const chat = connect<typeof contract>('chat')
chat.on('message', (m) => console.log(m.from, m.text))
chat.emit('send', { room: 'lobby', text: 'hi' })
```

Docs: https://fyrqo.com/docs/realtime
