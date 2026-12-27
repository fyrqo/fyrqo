---
title: Realtime
description: Typed channels, AsyncAPI 3, WebSocket, SSE, WebTransport, WebRTC signalling and optional native Rust transports.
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

export async function send(conn: Conn<typeof contract>, msg: { room: string; text: string }) {
  if (msg.room !== 'lobby') throw error(403)
  conn.to(msg.room).emit('message', { from: conn.id, text: msg.text })
}

export async function history(conn: Conn, input: { room: string }) {
  if (input.room !== 'lobby') throw error(403)
  return [] // the RPC's reply
}
```

An island connects in `onMount`, and closes the connection when it goes away:

```tsx title="src/components/Chat.tsx"
import { onMount, signal } from 'fyrqo'
import { connect } from 'fyrqo/realtime'

export function Chat() {
  const last = signal('Nothing yet')
  onMount(() => {
    const chat = connect('chat') // typed from src/channels/chat.ts
    chat.on('message', (m) => {
      last.value = `${m.from}: ${m.text}`
    })
    chat.emit('send', { room: 'lobby', text: 'hi' })
    void chat.rpc.history({ room: 'lobby' }).then((past) => console.log(past))
    return () => chat.close()
  })
  return <p>{last.value}</p>
}
```

Channel names are typed from `src/channels` (`.fyrqo/types/routes.d.ts`): `connect('chta')` is a type error, and the events and RPCs come from the channel's `contract` with no type import. `connect<typeof contract>('chat')` still works, for a client outside the app.

- **While a server renders the page** `connect()` opens nothing: its state is `connecting`, events go nowhere and calls get no answer. The browser connects. Data for the first HTML comes from the page's `loader`. A connection at the top of an island's file is shared by every place that uses it, and stays open as long as the page.
- **Outside a browser** (a script, an endpoint, another server) pass `baseUrl`: `connect<typeof contract>('chat', { baseUrl: 'https://app.example.com' })`. Without it nothing connects, and calls reject with a `ChannelError`. Keep a `connect()` with `baseUrl` out of the top of an island's file: a server loads that file too, and would connect.
- **Closing:** `close()` returns at once. What was sent over an open connection still reaches the server, on every transport, and then the connection ends. What waited for a connection is dropped, and calls without an answer reject. A server that takes nothing for 5 seconds is left.
- **`leave`** runs once for each connection that `join` let in, after the last of its messages, also when the visitor left while `join` ran. A handler that takes more than 5 seconds then holds `leave` up no longer. It runs to its end, and the messages behind it are dropped, with a line in the server's log.
- **Hooks:** opening a connection runs `src/hooks.ts`'s `before` hooks, then the `before` the channel exports (`export const before = [member]`). One can refuse the connection (return a `Response`, `throw error(401)`) before `join` runs, or add to `locals`. See [channel connections](/docs/middleware#channel-connections).
- **`conn`:** `id`, `locals` (from the `before` hooks), `url` (the address the connection was opened with), `platform` (the host's bindings, as `ctx.platform`; not in [portable code](/docs/rust-backend#portable-ts)), `data`/`set()` (shown in presence), `emit`, `join`/`leave`, `to(room).emit`, `broadcast`, `presence(room)`, `close`. Each connection is also in the room `conn:<id>`.
- **Validation:** every incoming message is checked against the contract; bad ones get an error frame with an RFC 9457 problem (RPC calls reject with `ChannelError`). Data whose schema is `.optional()` may be left out, and the handler gets `undefined`. With `.default(…)` it gets the default.
- **What the channel sends** is held to the contract too. `Conn<typeof contract>` takes only the events of `server`, each with its data. `fyrqo sync`, `dev` and `build` write the comparison of every channel with its contract to `.fyrqo/types/channels.ts`, so a missing handler, or one that takes or replies something else, is a type error there. `fyrqo dev` also compares what is sent (`api.validateResponses`, as for [endpoints](/docs/openapi#response-validation)): a reply that differs fails its call with a 500 that names the fields, an event that differs goes out, and the log says so.
- **A handler that fails** answers its own message only: `throw error(403)` (an `Err(error(403, …))` in Rust) with that status, anything else, a Rust panic included, with a 500 and a line in the server's log. [`handleError`](/docs/error-handling#reporting-errors) hears of the second kind (`where: 'channel'`). The connection stays open, and other visitors notice nothing. A `join` that fails refuses the connection.
- **A refused connection** (`throw error(401)` in a hook or `join`) stays closed: `onError` gets the problem once, `state` is `closed`, and calls reject with it. When the client router has shown the next page, the client asks once more, since the visitor may have signed in (not with `reconnect: false`). Every 4xx is a refusal except 400, 408, 425, 426 and 429, and so is a 501. After any other 5xx or a lost network it reconnects. With `transport: 'websocket'` it always reconnects: a browser does not say why a WebSocket was refused.
- **Room authorization** happens in the channel. `connect('chat', { room: 'lobby' })` sends a request for a room. Read `conn.url.searchParams.get('room')`, check it against the authenticated user’s allowed rooms and call `conn.join(room)`. A URL alone grants no membership. Only the connection’s own `conn:<id>` room is automatic. Check the destination of each send and history request as well.
- **Transports:** WebSocket, falling back to SSE + POST through any proxy, each time it connects: also when a WebSocket has not opened after 5 seconds, unless the server has said that it offers no SSE. The client reconnects with backoff, sends heartbeats and times out RPCs. `realtime.transports`, `heartbeat`, `maxMessageBytes` and `maxQueuedBytes` are [options](/docs/config).
- **Calls and retries:** a call or event made before the connection is open waits for it, through reconnections, and leaves once the server's `hello` has come (on any transport, IPC included, whatever order the link and the `hello` arrive in). A call that times out (`timeout`, 15 s by default) or meets `close()` before it left is never sent: retrying it cannot run it twice. A call that was sent and then timed out or lost its connection fails too, but the server may have run it: give a mutation an id of your own (`enqueue({ job, key: crypto.randomUUID() })`, kept across retries) and have the channel skip a key it has seen.
- **Slow clients:** a connection with more than 1 MiB of frames waiting to be sent (`realtime.maxQueuedBytes`; a stalled tab, a bad network) is closed at the next one instead of growing the server's memory (a WebSocket with code 1013), and the server's log says so once. A single frame may be larger than that. After such an end the client reconnects and `join` runs again; events sent while it was away are not replayed, so send state that matters again on `join`. A client's own calls never end its connection that way: while more than half of the limit waits for the client, its next message waits too. So a client can make many calls at once, however large the answers are (not on Workers with `realtime: 'isolate'`).
- **Fast clients:** a connection's messages are handled one at a time, in order. What waits for its turn has the same limit. Above it a WebSocket is closed with code 1008 and an SSE client's POST gets 429; the client reconnects in both cases. Raise the limit, or use calls and send the next one after the answer. The Rust server closes no connection for that: it reads the next message of a WebSocket or WebTransport stream when there is room again, so the client waits too.
- **Large messages:** a message over `realtime.maxMessageBytes` (64 KB) does not reach the channel, and `onError` hears of it with status 413. Node and the Rust server end the WebSocket then, before the message has come in whole (code 1009), and the client connects again. On the other hosts the connection stays open.
- **Clients out of reach:** a phone that loses its network closes nothing. A silent client gets a ping, and about two minutes after its last sign its connection is closed: `leave` runs and `presence` forgets it. A client that still takes what waits for it is there, however slow its network is. That holds for WebSockets on Bun, Deno, Node and the Rust server.
- **A server that stops** (`SIGTERM` at a deployment, or `stop()`) ends its connections at once: a WebSocket with code 1001, an SSE stream with its end. It first handles the messages that have come, and `leave` runs for each connection before `onStop` does, within `server.shutdown.timeout`. The client reconnects, to the new instance.
- **Servers out of reach:** the client notices them too, without an event from the browser. Over WebSocket it sends a ping every 25 seconds (its `heartbeat` option), and reconnects when no answer has come by the next one. A long message on a slow network looks the same, so each such connection is followed by one that waits twice as long, until a ping is answered in time again. Over SSE it reconnects when the server's own sign (`realtime.heartbeat`) has been missing twice.
- **Other origins:** pages of the origins in `app.trustedOrigins` and `cors` may connect, over WebSocket and SSE, with the visitor's cookies. A channel's address answers these origins with the CORS headers they need, whatever `cors` says for its path. A cookie crosses sites only with `SameSite=None`.
- **Security:** cross-site connections are refused (403), like cross-site forms. `conn.id` is not a secret, so you can show it to others (as `from` above): over SSE, the client's POSTs carry a separate token that only it received, in its `hello` frame, and the server takes frames only with that token, only for SSE sessions, and only when `sse` is among `realtime.transports`.

**Migrating an existing app** requires adding the membership check above wherever clients used the URL to subscribe. Reconnect established clients, including hibernating sockets, to apply the new checks. Restrict `broadcast` to information every connected client may see.

**SSE requires affinity.** Each POST must reach the process holding that stream. An automatic TypeScript worker count selects one process when the built app offers SSE channels. Explicit worker counts still apply. Run one worker per sticky upstream, or configure `realtime: { transports: ['websocket'] }` for a non-sticky pool. Room pub/sub does not route SSE POSTs. The client reports refused POSTs to `onError` and opens the connection again.

## Send from anywhere on the server

Loaders, actions, endpoints, hooks and [jobs](/docs/jobs) have `ctx.channels`, with the app's channels and the events of
their contracts:

```ts title="src/routes/api/support/+server.ts"
import { error, json, type RequestContext } from 'fyrqo/server'

export async function POST(ctx: RequestContext) {
  if (!ctx.locals.user) throw error(401)
  ctx.channels.chat.to('lobby').emit('message', { from: 'support', text: 'We are here' })
  ctx.channels.chat.broadcast('message', { from: 'support', text: 'Back in five minutes' })
  return json({ sent: true })
}
```

It goes the way `conn.to(room)` and `conn.broadcast` go in a handler: to the connections of this process, through the
[broker](#across-instances) to those of the others, on Cloudflare Workers to the room's Durable Object. The calls return
at once and do not say who heard them. `join` decides who is in a room: `conn.join('user:' + conn.locals.user.id)` gives a
person's connections one.

- **Several workers or instances** without `drivers.pubsub` reach only their own connections. A process that runs only
  jobs has none, so it needs the broker.
- **On Cloudflare Workers** `to(room)` reaches the connections that were opened with that `room`
  (`connect('chat', { room })`), and `to('conn:<id>')` throws: outside of the connection's object nothing knows where it is.
- **Where channels do not run**, a call throws and names the reason: an app without channels, a channel that this server
  does not serve, and Vercel, Netlify and AWS Lambda without `drivers.pubsub`. With it they reach the servers that keep
  the connections.
- **In a test** `createContext()` has nobody connected: a call does nothing. Give it `channels` of your own to see what
  the code sends.
- **In portable code** write the channel's name out: `ctx.channels.chat`, not `ctx.channels[name]`. In Rust it is
  `ctx.channel("chat")?.to(&room)?.emit(&event, &data)`.

## End a connection

`close(error(…))` ends connections from the server, for example those of a person who signed out:

```ts title="src/routes/api/sign-out/+server.ts"
import { error, json, type RequestContext } from 'fyrqo/server'

export async function POST(ctx: RequestContext) {
  const { user } = ctx.locals
  if (!user) throw error(401)
  // End the session here, then the connections that it opened.
  ctx.channels.chat.to(`user:${user.id}`).close(error(401, 'Signed out'))
  return json({ signedOut: true })
}
```

In a handler `conn.close(error(…))` ends the connection itself, and `conn.to(room).close(error(…))` those of a room.

- **The client** treats it as a refusal: `onError` gets the problem, `state` is `closed`, calls reject with it, and it
  does not connect again by itself. When the client router has shown the next page, it asks once more. This holds on
  every transport.
- **The server** sends that connection nothing more. Messages that still wait for their turn are dropped, and `leave`
  runs once, as always.
- **A client can connect again at any time**, so end the session first and have `before` or `join` refuse it. A page
  that was loaded before you updated to 0.25 reports the problem and then reconnects, with backoff, until it is refused.
- **A connection that is just opening** is not in the room yet, so a `close` at that moment misses it. In `join`, enter
  the person's room first, and only then ask your store whether they may still come in.
- **WebRTC:** a call between two browsers does not run through the server. Closing the signalling connection ends no
  call that is already open. Tell the clients to hang up with an event of your own.

## Limit a visitor

Two exports say how much one visitor may ask of a channel. Without them nothing is limited.

```ts
// src/channels/chat.ts
import { s } from 'fyrqo/openapi'
import { channel, type Conn } from 'fyrqo/realtime'

export const contract = channel({
  client: { say: s.string() },
  server: { said: s.string() },
})

/** At most 30 messages of one visitor in 10 seconds. */
export const rateLimit = { limit: 30, window: 10 }
/** At most 5 connections of one visitor at once. */
export const connections = { limit: 5 }

export function say(conn: Conn<typeof contract>, text: string) {
  conn.broadcast('said', text)
}
```

`key` says who one visitor is: `'ip'` (the default), `'session'` (the address for those without a session) or
`'global'` (everybody together), as for the [rate limits of routes](/docs/routing#route-rules). An IPv6 network of 64 bits is one
visitor. Behind a proxy, set `server.trustProxy`, or all visitors share the proxy's address.

- **A message past the limit** reaches neither its schema nor its handler. A call rejects with a 429, and an event gives
  `onError` a 429. Both have `retryAfter`, the seconds until the next window. The connection stays open. Events and calls
  count, over all connections of the visitor; the client's own pings do not.
- **A connection past the limit** is refused with 429 and `Retry-After`, after your `before` hooks and before `join`. The
  client keeps trying, with its usual pauses, and connects once there is room.

What to know before you choose the numbers:

- Each server process counts for itself, in memory. With four workers a visitor may get up to four times as much, and
  a restart begins at zero. On Cloudflare Workers each room's Durable Object counts, so the limits are per `room`.
  An object that has slept begins the messages at zero too, and it may sleep after some seconds of silence, so there a
  long `window` holds only while messages come. Connections it still counts.
- Each tab has a connection, and people in one office or on one mobile network may share an address. A connection that
  broke without a goodbye counts until the heartbeat notices, about two minutes by default. Leave room for both.
- A visitor whose address the host does not know shares one count with all others like that, and the log says so once.
- Both are object literals with whole numbers, and `connections` allows at least 1. Anything else stops the start. A
  function named `rateLimit` or `connections` is a handler like any other.
- What a [Tauri](/docs/apps) window asks its own process is not limited.
- In Rust it is `.rate_limit(30, 10, RateLimitKey::Ip)` and `.connections(5, RateLimitKey::Ip)` of a `Channel`, with
  the key from `fyrqo::spec`.

## Where channels run

| Host | WebSocket | SSE |
| --- | --- | --- |
| Rust server, Bun, Node, Deno | yes | yes |
| [Server in Duoryn](/docs/duoryn), with Bun or the Rust server behind it | yes | yes |
| Cloudflare Workers (TS or Rust) | yes, on Durable Objects | yes, on Durable Objects |
| Tauri app with the Rust runtime | IPC, no network | |
| Vercel, Netlify, AWS Lambda | no | no |

On Vercel, Netlify and AWS Lambda a function ends with its answer, and the next message can reach another one. So
nothing there keeps the connections and the rooms, and `fyrqo build` says so for an app with channels. AWS Lambda
refuses them with a 501. Run the channels as an app of their own on one of the other hosts. The pages connect to it with
`connect('chat', { baseUrl: 'https://live.example.com' })`, and it names their origin in `app.trustedOrigins`.

Rooms live in the server's memory, one hub per channel per instance. Several instances share them through a pub/sub broker (below), or keep one instance, or sticky sessions.

## Across instances

With `drivers.pubsub` in `src/hooks.ts` (the same broker as [`sync` stores](/docs/state-management#across-server-instances): your own Redis, Valkey or NATS client, or `memoryPubSub()` in tests), `to(room).emit` and `broadcast` on one instance reach the channel's connections on every other, once each: an instance ignores its own messages, since its connections already have the frame. `to('conn:<id>')` for a connection on another instance finds it there. `presence(room)` and `join` see the instance's own connections only. The messages, on the topic `fyrqo:ch:<channel>`, are the same bytes on the Rust runtime (`App::builder().pubsub(…)`), so TS and Rust instances can share a broker. On Cloudflare Workers, Durable Objects already reach every instance, so the broker isn't used for channels there.

**On Cloudflare Workers** channels run on Durable Objects, one per room, with no setup: the build adds the `FYRQO_CHANNELS` binding and the `FyrqoChannels` class to the Worker. A connection lives in the object of the room it connected with (`connect(name, { room })`; without one, the channel's own object). There, rooms, presence and `to()` work as on any host, and idle sockets hibernate, so a quiet room costs nothing. Across objects, `to(room)` reaches the members that connected with that room, and `broadcast` reaches every room; `presence(room)` and `join(room)` see only the connection's own object. `ctx.locals` cross into the object as JSON, so keep them serializable. The Rust runtime does the same with its own `FyrqoChannels` class, compiled into the Worker. `cloudflareAdapter({ realtime: 'isolate' })` keeps channels in the isolate instead, as on Pages. Clients connect over SSE there: a Worker cannot send one visitor's event to a WebSocket that another visitor's request opened, so it refuses WebSockets with 426, and the client goes on over SSE by itself. `fyrqo dev` runs channels in-process.

## Export channel contracts

`asyncapiDocument` describes the channels you select. Run a script before building either runtime
to publish a static document, or return `Response.json(document)` behind an authenticated endpoint.
Fyrqo creates no discovery endpoint automatically.

```ts title="scripts/channels.ts"
import { asyncapiDocument } from 'fyrqo/realtime'
import { contract as chat } from '../src/channels/chat.ts'

const document = asyncapiDocument({ chat }, { title: 'Messaging', version: '1' })
await Bun.write('public/asyncapi.json', JSON.stringify(document))
```

The AsyncAPI 3.0 document uses the server's perspective. Client events are `receive` operations
and server events are `send` operations. Each RPC has a request and a reply that can carry a
result or a problem, correlated by the frame's numeric `id`. Payloads describe the JSON frames,
including event and method names. Transport handshakes, heartbeats and room membership stay
outside this application contract. Review schema descriptions and examples before publishing.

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
are 64 KiB and 1 MiB. Configure both sides if changing those limits. `maxMessageBytes` is for what a
client sends: an answer or an event of the server may be larger, as over every transport. A client call
that exceeds the queue before sending fails with 413. A stream whose write queue is full takes no more:
what it has still arrives and is answered, then it closes, and the rest leaves over the next
connection.

When its page goes away, the client ends the session, and `leave` runs at once. What the page
sends in its own `pagehide` and `visibilitychange` functions goes out before that. Keep it small: a
browser gives a page that closes little time. A page that comes back from the browser's cache (the
Back button) connects again. A client that vanishes without a word, because its network is gone, is
let go when the connection has been silent for the idle time of the host or of the browser,
whichever is shorter. In Chrome that is 30 seconds.

```ts title="src/server/web-transport.ts"
import { acceptWebTransport } from 'fyrqo/realtime'
import { handler } from '../../dist/server/entry.js'

/** `request`: a trusted HTTPS channel GET. `session`: what the host accepted for it. */
export async function serveSession(request: Request, session: WebTransport) {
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
}
```

A Deno QUIC host can pass a session from `Deno.upgradeWebTransport` where that API is available.
`acceptWebTransport(handler, request, stream, platform?)` runs the normal channel hooks and
`join`. It resolves to the refusal response, or to 204 when the accepted stream has ended and
the last answers are written. Abort `request.signal` on host shutdown. Restrict the host to a
single stream per session and bound the initial wait for a stream.

A Rust host inserts `fyrqo::realtime::WebTransport` into the trusted channel GET's request
extensions, runs `app.fetch`, then calls
`fyrqo_server::webtransport::serve(&mut response, recv, send, timeout).await` with Tokio
`AsyncRead` and `AsyncWrite` halves. The timeout bounds the client preface, and the last answers
to a client that has ended its stream. `Ok` says that the stream has ended: the client reads the
rest of it, then ends the session. A header cannot request this upgrade. Both hosts expect four
zero bytes to open the stream, then a four-byte big-endian length followed by the UTF-8 JSON
bytes of each channel frame in either direction. Invalid lengths and malformed UTF-8 end the
stream. Datagram and unordered delivery are outside this channel protocol.

### A dedicated Rust listener

Enable the `webtransport` Cargo feature of `fyrqo-server` to accept HTTPS CONNECT directly.
Bind a dedicated UDP socket. A conventional HTTP/3 listener cannot share that socket. Use a
certificate valid for the public authority. List each page origin exactly, without a trailing
slash. A page on another origin also needs the application's `app.trustedOrigins` entry.
The values below are deployment examples.

```rust
use fyrqo_server::{Server, webtransport::{Identity, Listener, Policy}};
use std::{net::UdpSocket, sync::Arc, time::Duration};

async fn channels(server: Arc<Server>, stop: impl std::future::Future<Output = ()>)
    -> Result<(), Box<dyn std::error::Error>>
{
    let identity = Identity::load_pemfiles("chain.pem", "key.pem").await?;
    let listener = Listener::new(UdpSocket::bind("0.0.0.0:4433")?, identity, Policy {
        authority: "stream.example.org:4433".parse()?,
        origins: vec!["https://app.example.org".into()],
        max_sessions: 256,
        handshake_timeout: Duration::from_secs(8),
        idle_timeout: Duration::from_secs(60),
    })?;
    listener.run(server, stop).await?;
    Ok(())
}
```

Pass the same started `Arc<Server>` to your listeners. The host runs `start` and `on_start` once,
signals shutdown and runs `on_stop` once. The listener validates the remote address, authority,
page origin and channel path before accepting. The app's `before` and `join` hooks still
authorize each connection. An origin alone does not authenticate a user. Browser WebTransport
cannot set custom authorization headers. Avoid putting bearer tokens in URLs. For protected
sessions, authorize a short-lived credential in a first channel message and deny protected
operations and broadcasts until it succeeds.

`max_sessions` counts every connection, from its first packet to its end. A client has
`handshake_timeout` to be admitted and open its stream, and then once more to send the first
bytes. Later its connection is closed. Until it is admitted the server holds at most 64 KiB of
what it sends. After that, `realtime.maxQueuedBytes` of its messages can wait for a slow handler,
and 1 MiB more in the stream. When a client goes away or the listener stops, the messages that
have arrived still have `handshake_timeout` to be handled, and then `leave` runs.

```ts
const chat = connect('chat', { baseUrl: 'https://stream.example.org:4433', transport: webTransport() })
```

## WebRTC

`peer(signalling, { to: otherId, initiator: true })` returns a browser `RTCPeerConnection`.
Add data channels or media tracks as usual. Relay the `signal` event in your channel, as
`examples/basic` does. Authorize both participants and set `from` to the sender's server-assigned
`conn.id`. Either side can add a track or a channel at any time, also during the call. Give
`initiator: true` to one of them: when both add something in the same moment, its offer goes first.
The other side also leaves it the first offer of the call, and sends its own when none has come
after a second.

```ts
import { connect, peer } from 'fyrqo/realtime'

const signalling = connect<unknown>('rtc')
const stop = new AbortController()
const pc = peer(signalling, {
  to: '4f0c…', // the other one's `conn.id`, from your channel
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
framework relays offers, answers and candidates. Signalling
is serialized, with early ICE candidates held until the remote description is applied.
`maxQueuedBytes` bounds pending signalling (1 MiB by default). An overflow or negotiation
failure closes the peer and calls `onError`.

### A native Rust peer

Enable the separate `webrtc` feature of `fyrqo-server` for a Rust endpoint that exchanges data
messages and encoded audio or video. It uses str0m for ICE, DTLS, SCTP and SRTP. Each `Peer`
owns a Tokio UDP socket on a concrete, reachable IP. Authorize both signalling participants
first. Restrict the network policy to approved remote addresses, including any relay. The
example permits one previously verified address.

```rust
use fyrqo_server::webrtc::{Limits, Peer, engine::{Event, RtcConfig}};
use std::{io, net::SocketAddr};
use tokio::net::UdpSocket;

async fn receive(socket: UdpSocket, remote: SocketAddr, offer: serde_json::Value,
                 reply: impl FnOnce(serde_json::Value)) -> io::Result<Vec<u8>> {
    let limits = Limits { signal_bytes: 65536, pending_items: 256, datagram_bytes: 2500 };
    let mut peer = Peer::new(socket, RtcConfig::new(), limits, move |addr| addr == remote)?;
    let answer = peer.signal(&offer)?.ok_or(io::ErrorKind::InvalidData)?;
    reply(answer);
    loop {
        if let Event::ChannelData(frame) = peer.next_event().await? {
            return Ok(frame.data);
        }
    }
}
```

This receiver assumes a complete offer. For trickle ICE, drive `peer.next_event()` alongside the
authenticated channel receiver in `tokio::select!`. Apply each `signal.data` with `peer.signal`
and deliver any answer to that sender only. To initiate, call `peer.offer` with a closure that
adds media or a channel, send the returned offer and apply the answer. Then give the browser's
`peer()` `initiator: false`: when both offer in the same moment, the Rust peer's offer goes first,
`peer.signal` gives no answer to the other one, and the browser offers again. For a Rust peer that
only answers, give the browser `initiator: true`: it sends its offer at once.
Use `peer.send_data` after `Event::ChannelOpen` and respect `false` for backpressure.
`Event::MediaData` carries encoded frames. `peer.media` provides a writer for negotiated payloads.

Set an application timeout and a peer count limit. Drop the peer on errors or disconnect.
The byte limit covers SDP and ICE text over the peer's lifetime. The item limit bounds queued
events and outgoing datagrams. Configure SCTP limits through `RtcConfig`, leave RTP mode off
and keep fingerprint verification on. Use numeric UDP candidates reachable by the server.
The peer ignores trickled mDNS addresses. The host provides any required relay,
media codecs, recording or conferencing. Both Cargo features are off by default.
