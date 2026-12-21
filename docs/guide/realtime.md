---
title: Realtime
description: Typed channels with events, RPC, rooms and presence over WebSocket, SSE or host-provided WebTransport on both runtimes, plus WebRTC signalling.
section: Data & server
order: 11
---

# Realtime

A file in `src/channels/` is a channel, served at `/_fyrqo/ch/<name>`. It exports a typed contract and a handler per event or call:

```ts title="src/channels/chat.ts"
import { s } from 'fyrqo/openapi'
import { type Conn, channel } from 'fyrqo/realtime'
import { error } from 'fyrqo/server'

export const contract = channel({
  client: { send: s.object({ room: s.string(), text: s.string().min(1).max(500) }) },
  server: { message: s.object({ from: s.string(), text: s.string() }) },
  rpc: { history: { input: s.object({ room: s.string() }), output: s.array(s.unknown()) } },
})

export async function join(conn: Conn) {
  if (!conn.locals.user) throw error(401) // refuses the connection
  conn.join('lobby')
}

export async function send(conn: Conn, msg: { room: string; text: string }) {
  conn.to(msg.room).emit('message', { from: conn.id, text: msg.text })
}

export async function history(conn: Conn, input: { room: string }) {
  return [] // the RPC's reply
}
```

```ts title="an island"
import { connect } from 'fyrqo/realtime'

const chat = connect('chat') // typed from src/channels/chat.ts
chat.on('message', (m) => console.log(m.from, m.text))
chat.emit('send', { room: 'lobby', text: 'hi' })
const past = await chat.rpc.history({ room: 'lobby' })
```

Channel names are typed from `src/channels` (`.fyrqo/types/routes.d.ts`): `connect('chta')` is a type error, and the events and RPCs come from the channel's `contract` with no type import. `connect<typeof contract>('chat')` still works, for a client outside the app.

- **Hooks:** opening a connection runs `src/hooks.ts`'s `before` hooks, then the `before` the channel exports (`export const before = [member]`). One can refuse the connection (return a `Response`, `throw error(401)`) before `join` runs, or add to `locals`. See [channel connections](/docs/middleware#channel-connections).
- **`conn`:** `id`, `locals` (from the `before` hooks), `url`, `platform` (the host's bindings, as `ctx.platform`), `data`/`set()` (shown in presence), `emit`, `join`/`leave`, `to(room).emit`, `broadcast`, `presence(room)`. Each connection is also in the room `conn:<id>`.
- **Validation:** every incoming message is checked against the contract; bad ones get an error frame with an RFC 9457 problem (RPC calls reject with `ChannelError`).
- **Rooms on connect:** `connect('chat', { room: 'lobby' })` joins `lobby` before your `join` runs.
- **Transports:** WebSocket, falling back to SSE + POST through any proxy. The client reconnects with backoff, sends heartbeats and times out RPCs. `realtime.transports`, `heartbeat`, `maxMessageBytes` and `maxQueuedBytes` are [options](/docs/config).
- **Calls and retries:** a call or event made before the connection is open waits for it, through reconnections, and leaves once the server's `hello` has come (on any transport, IPC included, whatever order the link and the `hello` arrive in). A call that times out (`timeout`, 15 s by default) or meets `close()` before it left is never sent: retrying it cannot run it twice. A call that was sent and then timed out or lost its connection fails too, but the server may have run it: give a mutation an id of your own (`enqueue({ job, key: crypto.randomUUID() })`, kept across retries) and have the channel skip a key it has seen.
- **Slow clients:** a connection with more than 1 MiB of frames waiting to be sent (`realtime.maxQueuedBytes`; a stalled tab, a bad network) is closed instead of growing the server's memory. The client reconnects and `join` runs again; events sent while it was away are not replayed, so send state that matters again on `join`.
- **Security:** cross-site connections are refused (403), like cross-site forms. `conn.id` is not a secret, so you can show it to others (as `from` above): over SSE, the client's POSTs carry a separate token that only it received, in its `hello` frame, and the server takes frames only with that token, only for SSE sessions, and only when `sse` is among `realtime.transports`.

| Host | WebSocket | SSE |
| --- | --- | --- |
| Rust server, Bun, Node, Deno | yes | yes |
| Cloudflare Workers (TS or Rust) | yes, on Durable Objects | yes, on Durable Objects |
| Tauri app with the Rust runtime | IPC, no network | |

Rooms live in the server's memory, one hub per channel per instance. Several instances share them through a pub/sub broker (below), or keep one instance, or sticky sessions.

## Across instances

With `drivers.pubsub` in `src/hooks.ts` (the same broker as [`sync` stores](/docs/state-management#across-server-instances): your own Redis, Valkey or NATS client, or `memoryPubSub()` in tests), `to(room).emit` and `broadcast` on one instance reach the channel's connections on every other, once each: an instance ignores its own messages, since its connections already have the frame. `to('conn:<id>')` for a connection on another instance finds it there. `presence(room)` and `join` see the instance's own connections only. The messages, on the topic `fyrqo:ch:<channel>`, are the same bytes on the Rust runtime (`App::builder().pubsub(…)`), so TS and Rust instances can share a broker. On Cloudflare Workers, Durable Objects already reach every instance, so the broker isn't used for channels there.

**On Cloudflare Workers** channels run on Durable Objects, one per room, with no setup: the build adds the `FYRQO_CHANNELS` binding and the `FyrqoChannels` class to the Worker. A connection lives in the object of the room it connected with (`connect(name, { room })`; without one, the channel's own object). There, rooms, presence and `to()` work as on any host, and idle sockets hibernate, so a quiet room costs nothing. Across objects, `to(room)` reaches the members that connected with that room, and `broadcast` reaches every room; `presence(room)` and `join(room)` see only the connection's own object. `ctx.locals` cross into the object as JSON, so keep them serializable. The Rust runtime does the same with its own `FyrqoChannels` class, compiled into the Worker. `cloudflareAdapter({ realtime: 'isolate' })` keeps channels in the isolate instead (as on Pages; SSE only with the Rust runtime), and `fyrqo dev` runs them in-process.

## WebTransport

Use one reliable, ordered bidirectional stream per channel when your host accepts WebTransport
sessions. The default client still chooses IPC, WebSocket or SSE. Enabling HTTP/3 alone does
not create a WebTransport endpoint. WebTransport needs a secure origin and a host that accepts
the extended CONNECT handshake.

1. In the app's configuration set `realtime: { transports: ['websocket', 'sse', 'webtransport'] }`.
   Omit WebSocket or SSE only if every client has another way to reach this channel.
2. In a supported browser pass `webTransport()` explicitly. A browser without WebTransport can
   use the ordinary client. If a selected WebTransport connection fails, retries stay on that
   transport. Use `reconnect: false` to handle failure yourself.
3. On the host bind the accepted stream to the same channel handler. Preserve the original
   HTTPS URL, query, Origin and verified identity. Enforce connection quotas, idle timeouts
   and origin and authentication checks at the handshake. Never accept a client-supplied
   request object as proof of an authenticated handshake.

```ts title="Browser"
import { connect, webTransport } from 'fyrqo/realtime'

const chat = connect('chat', {
  room: 'lobby',
  transport: typeof WebTransport === 'undefined' ? 'auto' : webTransport(),
})
```

The client accepts `webTransport({ create, maxMessageBytes, maxQueuedBytes, timeout })`.
`create(url)` can construct a host-native session. The default calls `new WebTransport(url)`.
The default connection deadline is 60 seconds. The default message and outgoing queue limits
are 64 KiB and 1 MiB. Configure both sides if changing those limits. A client call that exceeds
the queue before sending fails with 413. A stalled stream closes when its write queue fills.

```ts title="TypeScript host with an accepted session"
import { acceptWebTransport } from 'fyrqo/realtime'

// The host supplies the app handler, a trusted HTTPS channel GET and an accepted session.
await session.ready
const reader = session.incomingBidirectionalStreams.getReader()
try {
  const { value: stream, done } = await reader.read()
  if (!done) {
    const result = await acceptWebTransport(handler, request, stream)
    if (result.status !== 204) await result.body?.cancel()
  }
} finally {
  reader.releaseLock()
  session.close()
}
```

A Deno QUIC host can pass a session from `Deno.upgradeWebTransport` where that API is available.
`acceptWebTransport(handler, request, stream, platform?)` runs the normal channel hooks and
`join`. It resolves to the refusal response or to 204 when the accepted stream ends. Abort
`request.signal` on host shutdown. Restrict the host to a single stream per session and bound
the initial wait for a stream.

A Rust host inserts `fyrqo::realtime::WebTransport` into the trusted channel GET's request
extensions, runs `app.fetch`, then calls
`fyrqo_server::webtransport::serve(&mut response, recv, send, timeout).await` with Tokio
`AsyncRead` and `AsyncWrite` halves. The timeout bounds the client preface. A header cannot
request this upgrade. Both hosts expect four zero bytes to open the stream, then a four-byte
big-endian length followed by the UTF-8 JSON bytes of each channel frame in either direction.
Invalid lengths and malformed UTF-8 end the stream. Datagram and unordered delivery are outside
this channel protocol.

## WebRTC

`peer(signalling, { to: otherId, initiator: true })` returns a browser `RTCPeerConnection`.
Add data channels or media tracks as usual. Relay the `signal` event in your channel, as
`examples/basic` does. Authorize both participants and set `from` to the sender's server-assigned
`conn.id`. Only one peer should initiate.

```ts
import { connect, peer } from 'fyrqo/realtime'

const signalling = connect<unknown>('rtc')
const stop = new AbortController()
const pc = peer(signalling, {
  to: otherId,
  initiator: true,
  signal: stop.signal,
  onError: (error) => console.error(error),
})
const data = pc.createDataChannel('updates')
// On teardown, stop.abort() removes the signal listener and closes this peer.
```

For a server process with a native WebRTC engine, pass
`peer(signalling, { to, initiator: false, connection: nativePeer, signal })`. The return
value retains that engine's concrete type. The host supplies ICE and media support. The
framework relays offers, answers and candidates and includes no media server. Signalling
is serialized, with early ICE candidates held until the remote description is applied.
`maxQueuedBytes` bounds pending signalling (1 MiB by default). An overflow or negotiation
failure closes the peer and calls `onError`.
