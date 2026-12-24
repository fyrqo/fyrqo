// Type tests of `fyrqo/realtime` (RFC 0020). Type-checked by `bun run typecheck`, never run.
import { expectTypeOf } from 'bun:test'
import { s } from 'fyrqo/openapi'
import {
  type AsyncApiDocument,
  acceptWebTransport,
  asyncapiDocument,
  type ChannelContract,
  ChannelError,
  type ChannelFunctions,
  type ChannelId,
  type ChannelSender,
  type Channels,
  type Conn,
  type Connection,
  type ConnectOptions,
  channel,
  connect,
  type IpcTransport,
  type PeerOptions,
  type Problem,
  peer,
  type ServerChannels,
  type State,
  setIpcTransport,
  type Transport,
  webTransport,
} from 'fyrqo/realtime'
import { error } from 'fyrqo/server'

// channel: a contract of client events, server events and RPCs, each with a schema.
const chat = channel({
  client: { say: s.object({ text: s.string() }) },
  server: { said: s.object({ text: s.string(), from: s.string() }) },
  rpc: { count: { input: s.object({ room: s.string() }), output: s.integer() } },
})
expectTypeOf(
  asyncapiDocument({ chat }, { title: 'Messages', version: '1' }),
).toEqualTypeOf<AsyncApiDocument>()
expectTypeOf<AsyncApiDocument['asyncapi']>().toEqualTypeOf<'3.0.0'>()
// @ts-expect-error generate from channel contracts, never from handler modules or JSON
asyncapiDocument({ chat: { say: 'text' } }, { title: 'Messages', version: '1' })
expectTypeOf(channel({})).toEqualTypeOf<
  ChannelContract<Record<never, never>, Record<never, never>, Record<never, never>>
>()
type None = Record<never, never>
expectTypeOf<ChannelContract<None, None, None>['__channel']>().toEqualTypeOf<true>()
// @ts-expect-error events are schemas
channel({ client: { say: 'text' } })

// connect: the connection is typed by the contract it is given.
const conn = connect<typeof chat>('chat')
expectTypeOf(connect<typeof chat>('chat')).toEqualTypeOf<Connection<typeof chat>>()
expectTypeOf(conn.emit).parameters.toEqualTypeOf<['say', { text: string }]>()
expectTypeOf(conn.rpc.count).toEqualTypeOf<(input: { room: string }) => Promise<number>>()
conn.on('said', (data) => expectTypeOf(data).toEqualTypeOf<{ text: string; from: string }>())
// @ts-expect-error the client sends only its own events
conn.emit('said', { text: 'x', from: 'y' })
// @ts-expect-error an event's data is checked
conn.emit('say', { text: 1 })
expectTypeOf<Connection<typeof chat>['state']>().toEqualTypeOf<State>()
expectTypeOf<Connection<typeof chat>['transport']>().toEqualTypeOf<Transport | null>()
expectTypeOf<Connection<typeof chat>['onError']>().toEqualTypeOf<
  (fn: (problem: Problem) => void) => () => void
>()
// Without a contract and with no channels declared, a name is not a known channel.
expectTypeOf<ChannelId>().toBeNever()
expectTypeOf<keyof Channels>().toBeNever()
expectTypeOf(connect<typeof chat>('chat', { room: 'a', timeout: 5000 })).toEqualTypeOf<
  Connection<typeof chat>
>()
// @ts-expect-error a channel's name is a declared one, or the contract is given
connect('chat')

// States, transports and options.
expectTypeOf<State>().toEqualTypeOf<'connecting' | 'open' | 'closed'>()
expectTypeOf<Transport>().toEqualTypeOf<'websocket' | 'sse' | 'ipc' | 'webtransport'>()
expectTypeOf<ConnectOptions['transport']>().toEqualTypeOf<
  Exclude<Transport, 'webtransport'> | ReturnType<typeof webTransport> | 'auto' | undefined
>()
expectTypeOf(acceptWebTransport).returns.toEqualTypeOf<Promise<Response>>()
expectTypeOf(webTransport().maxMessageBytes).toBeNumber()
expectTypeOf(connect<typeof chat>('chat', { transport: webTransport() })).toEqualTypeOf<
  Connection<typeof chat>
>()
// @ts-expect-error WebTransport requires the opt-in stream implementation
connect<typeof chat>('chat', { transport: 'webtransport' })
expectTypeOf<ConnectOptions['reconnect']>().toEqualTypeOf<
  { min?: number; max?: number } | false | undefined
>()
// @ts-expect-error the transports are websocket, sse and ipc
export const badOptions: ConnectOptions = { transport: 'tcp' }

// IPC: an in-process transport (Tauri).
expectTypeOf(setIpcTransport).toEqualTypeOf<(transport: IpcTransport | null) => void>()
expectTypeOf<IpcTransport['open']>().returns.toEqualTypeOf<
  Promise<{ send(text: string): void; close(): void }>
>()

// Errors: a problem from the server.
expectTypeOf(ChannelError).constructorParameters.toEqualTypeOf<[problem: Problem]>()
expectTypeOf<ChannelError['problem']>().toEqualTypeOf<Problem>()
expectTypeOf<Problem>().toExtend<{ type: string; title: string; status: number; detail?: string }>()

// peer: WebRTC over a connection's `signal` event. Only an untyped connection is taken: a typed one is refused even
// when its contract declares `signal` (its `emit` and `on` are narrower than what `peer` asks for).
const signalling = connect<unknown>('rtc')
expectTypeOf(peer(signalling, { to: 'other', initiator: true })).toEqualTypeOf<RTCPeerConnection>()
expectTypeOf<PeerOptions>().toEqualTypeOf<{
  to: string
  initiator: boolean
  rtc?: RTCConfiguration
  event?: string
  signal?: AbortSignal
  onError?: (error: unknown) => void
  maxQueuedBytes?: number
}>()
// @ts-expect-error a peer needs the other connection's id
peer(signalling, { initiator: true })

// Conn: a connection as the channel module sees it on the server. It sends any event.
expectTypeOf<Conn['id']>().toBeString()
expectTypeOf<Conn['locals']>().toEqualTypeOf<Record<string, unknown>>()
const greet = (conn: Conn): void => {
  conn.emit('anything')
  conn.to('room').emit('anything', 1)
  conn.broadcast('anything', { text: 'x' })
}
// With the contract, the events that one names.
export const typed = (conn: Conn<typeof chat>): void => {
  const said = { text: 'x', from: 'y' }
  conn.emit('said', said)
  conn.to('room').emit('said', said)
  conn.broadcast('said', said)
  // @ts-expect-error no such event
  conn.emit('sad', said)
  // @ts-expect-error a client's event
  conn.broadcast('say', { text: 'x' })
  // @ts-expect-error an event's data is checked
  conn.to('room').emit('said', { text: 1, from: 'y' })
  // @ts-expect-error what an event carries is not left out
  conn.emit('said')
  conn.close(error(401, 'Signed out'))
  conn.to('room').close(error(401))
  // @ts-expect-error a reason is an HTTP error
  conn.close(new Error('Signed out'))
  // A function for the connections of every channel takes it.
  greet(conn)
}

// ChannelSender: what `ctx.channels.<name>` does, with the channel's own events. The names are the app's.
expectTypeOf<ServerChannels>().toEqualTypeOf<Record<never, never>>()
expectTypeOf<keyof ChannelSender>().toEqualTypeOf<'to' | 'broadcast'>()
export const outside = (sender: ChannelSender<typeof chat>): void => {
  sender.to('room').emit('said', { text: 'x', from: 'y' })
  sender.to('room').close(error(401))
  sender.broadcast('said', { text: 'x', from: 'y' })
  // @ts-expect-error a client's event
  sender.broadcast('say', { text: 'x' })
}

// ChannelFunctions: what a channel's module has to export for its contract. `fyrqo sync` writes the comparison down.
const room = {
  contract: chat,
  join: (conn: Conn) => conn.join('room'),
  say: async (conn: Conn<typeof chat>, { text }: { text: string }) =>
    conn.broadcast('said', { text, from: conn.id }),
  count: async (_: Conn, input: { room: string }) => input.room.length,
}
expectTypeOf(room).toExtend<ChannelFunctions<typeof room>>()
expectTypeOf<keyof ChannelFunctions<typeof room>>().toEqualTypeOf<
  'before' | 'join' | 'leave' | 'rateLimit' | 'connections' | 'say' | 'count'
>()
type Exports<Wanted, Module extends Wanted> = Module
const { say: _, ...silent } = room
// @ts-expect-error nobody handles `say`
export type Missing = Exports<ChannelFunctions<typeof silent>, typeof silent>
const limited = { ...room, rateLimit: { limit: 30, window: 10 }, connections: { limit: 5 } }
export type Limited = Exports<ChannelFunctions<typeof limited>, typeof limited>
const endless = { ...room, rateLimit: { limit: 30 } }
// @ts-expect-error a limit needs its window
export type Endless = Exports<ChannelFunctions<typeof endless>, typeof endless>
const input = { ...room, count: async (_: Conn, input: { room: number }) => input.room }
// @ts-expect-error `count` takes something else
export type Input = Exports<ChannelFunctions<typeof input>, typeof input>
const reply = { ...room, count: async () => 'three' }
// @ts-expect-error `count` answers something else
export type Reply = Exports<ChannelFunctions<typeof reply>, typeof reply>
// What is sent becomes JSON: read-only data will do, and nothing at all is `null`.
const board = channel({
  server: { named: s.object({ names: s.array(s.string()) }) },
  rpc: {
    names: { input: s.null(), output: s.array(s.object({ tags: s.array(s.string()) })) },
    touch: { input: s.null(), output: s.null() },
  },
})
const state: readonly { readonly tags: readonly string[] }[] = [{ tags: ['a'] }]
const given = {
  contract: board,
  join: (conn: Conn<typeof board>) => conn.emit('named', { names: state.flatMap((x) => x.tags) }),
  leave: (conn: Conn<typeof board>) => conn.broadcast('named', { names: ['a'] as const }),
  names: () => state,
  touch: async () => {},
}
export type ReadOnly = Exports<ChannelFunctions<typeof given>, typeof given>
const nothing = { ...given, names: () => {} }
// @ts-expect-error `names` owes a list
export type Nothing = Exports<ChannelFunctions<typeof nothing>, typeof nothing>
const untyped = { join: (conn: Conn) => conn.join('room'), anything: () => 1 }
export type Untyped = Exports<ChannelFunctions<typeof untyped>, typeof untyped>

// What may be left out: the argument too.
const loose = channel({
  client: { clear: s.string().optional() },
  server: { cleared: s.unknown() },
  rpc: {
    list: { input: s.object({ page: s.integer() }).optional(), output: s.array(s.string()) },
  },
})
const lists = connect<typeof loose>('lists')
lists.emit('clear')
lists.emit('clear', 'all')
expectTypeOf(lists.rpc.list()).toEqualTypeOf<Promise<string[]>>()
expectTypeOf(lists.rpc.list({ page: 1 })).toEqualTypeOf<Promise<string[]>>()
export const quiet = (conn: Conn<typeof loose>): void => conn.emit('cleared')
