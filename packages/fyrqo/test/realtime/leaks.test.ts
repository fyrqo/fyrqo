/**
 * Realtime subscriptions let go of what is closed (RFC 0017): a connection that joins rooms, sends and is answered,
 * then goes away, many times over, leaves the hub empty and the heap where it was.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import {
  type ChannelModule,
  type Conn,
  resetChannels,
  serveChannel,
} from '../../src/realtime/index.ts'
import { CHANNEL_TOKEN_HEADER } from '../../src/realtime/protocol.ts'
import { Hub } from '../../src/realtime/server.ts'
import { collect, growth, MAX_GROWTH } from '../core/leak.ts'

const mod: ChannelModule = {
  join(conn: Conn) {
    conn.set({ id: conn.id })
    conn.join('lobby')
    conn.join(`private:${conn.id}`)
    conn.to('lobby').emit('presence', conn.presence('lobby'))
  },
  say(conn: Conn, text: unknown) {
    conn.to('lobby').emit('said', { from: conn.id, text })
  },
}

const defaults = { heartbeat: 60_000, maxMessageBytes: 1024, transports: ['sse'] as const }

afterEach(resetChannels)

/** One subscription over SSE, the transport any host offers: opened, a frame sent and answered, then closed. */
async function subscribe(hub: Hub, seen?: (session: object) => void): Promise<void> {
  const serve = (request: Request): Promise<Response> =>
    serveChannel({
      name: 'leak',
      mod,
      request,
      url: new URL(request.url),
      locals: {},
      hub,
      defaults,
    })
  const res = await serve(
    new Request('http://localhost/_fyrqo/ch/leak', { headers: { accept: 'text/event-stream' } }),
  )
  const reader = (res.body as ReadableStream<Uint8Array>).getReader()
  const hello = JSON.parse(new TextDecoder().decode((await reader.read()).value).slice(6)) as {
    id: string
    token: string
  }
  await serve(
    new Request(`http://localhost/_fyrqo/ch/leak?sid=${hello.id}`, {
      method: 'POST',
      headers: { [CHANNEL_TOKEN_HEADER]: hello.token },
      body: JSON.stringify({ t: 'emit', e: 'say', d: 'hi' }),
    }),
  )
  const session = hub.sessions.get(hello.id)
  if (session) seen?.(session)
  await session?.receive('{"t":"ping"}', defaults.maxMessageBytes)
  // The client goes away: the stream is cancelled, as a host does when the connection closes.
  await reader.cancel()
}

describe('leaks (RFC 0017)', () => {
  test('subscriptions opened, joined to rooms and closed leave the hub empty and the heap flat', async () => {
    const hub = new Hub()
    const objects = await growth(() => subscribe(hub))
    expect(hub.sessions.size).toBe(0)
    // Every room a connection was the last one in is gone with it.
    expect(hub.presence('lobby')).toEqual([])
    expect(objects).toBeLessThan(MAX_GROWTH)
  })

  test('a closed session is collected', async () => {
    const hub = new Hub()
    let ref: WeakRef<object> | undefined
    await subscribe(hub, (session) => {
      ref = new WeakRef(session)
    })
    expect(ref).toBeDefined()
    await collect()
    expect(ref?.deref()).toBeUndefined()
  })
})
