/**
 * Channel rooms across server instances (RFC 0016): two hubs of one channel, as two instances would have, relayed
 * through one in-process broker. And the messages both runtimes write (`test/spec/fixtures/pubsub.json`).
 */
import { expect, test } from 'bun:test'
import { PUBSUB_CHANNEL_TOPIC, PUBSUB_STORE_TOPIC } from '#config/defaults'
import { memoryPubSub, type PubSub } from '#data'
import { decodeRelay, encodeRelay, pubsubRelay } from '../../src/realtime/relay.ts'
import {
  type ChannelModule,
  type Conn,
  Hub,
  open,
  type Session,
} from '../../src/realtime/server.ts'
import { decodeSync, encodeSync } from '../../src/store/sync.ts'
import fixtures from '../spec/fixtures/pubsub.json'

const mod: ChannelModule = {
  join(c) {
    if (c.url.searchParams.get('room') === 'room') c.join('room')
  },
  say: (c: Conn, d: unknown) => c.to('room').emit('said', d),
  shout: (c: Conn, d: unknown) => c.broadcast('shouted', d),
  whisper: (c: Conn, d: unknown) => c.to(`conn:${String(d)}`).emit('whispered', d),
}

/** One instance's hub of channel `chat`, relayed through `broker`. */
function instance(broker: PubSub) {
  const at: { hub?: Hub } = {}
  const { relay, stop } = pubsubRelay(broker, 'chat', (room, text) => at.hub?.deliver(room, text))
  const hub = new Hub(relay)
  at.hub = hub
  return { hub, stop }
}

/** A connection to `hub` (in `room` when given), and the frames it gets. */
async function connection(hub: Hub, room?: string): Promise<{ s: Session; got: string[] }> {
  const url = new URL(`http://localhost/_fyrqo/ch/chat${room ? `?room=${room}` : ''}`)
  const s = await open('chat', mod, {}, url, undefined, hub)
  if (s instanceof Response) throw new Error('refused')
  const got: string[] = []
  s.attach((text) => {
    if (!text.includes('"hello"')) got.push(text)
  })
  return { s, got }
}

const delivered = () => new Promise((r) => setTimeout(r, 0))

test('rooms and broadcasts reach the connections of another instance, once each', async () => {
  const broker = memoryPubSub()
  const one = instance(broker)
  const two = instance(broker)
  const a = await connection(one.hub, 'room')
  const b = await connection(two.hub, 'room')
  const lone = await connection(two.hub)
  await b.s.receive('{"t":"emit","e":"say","d":"hi"}', 1024)
  await delivered()
  const said = '{"t":"emit","e":"said","d":"hi"}'
  expect([a.got, b.got, lone.got]).toEqual([[said], [said], []])
  await a.s.receive('{"t":"emit","e":"shout","d":"all"}', 1024)
  await delivered()
  const shouted = '{"t":"emit","e":"shouted","d":"all"}'
  expect([a.got.at(-1), b.got.at(-1), lone.got]).toEqual([shouted, shouted, [shouted]])
  // A connection's own room finds it on the other instance, and stays local when it is here.
  await a.s.receive(`{"t":"emit","e":"whisper","d":"${b.s.id}"}`, 1024)
  await delivered()
  expect(b.got.at(-1)).toBe(`{"t":"emit","e":"whispered","d":"${b.s.id}"}`)
  expect(a.got.length).toBe(2)
  one.stop()
  two.stop()
})

test('a hub that stops hears nothing more', async () => {
  const broker = memoryPubSub()
  const one = instance(broker)
  const two = instance(broker)
  const a = await connection(one.hub, 'room')
  const b = await connection(two.hub, 'room')
  one.stop()
  await b.s.receive('{"t":"emit","e":"say","d":"x"}', 1024)
  await delivered()
  expect(a.got).toEqual([])
  two.stop()
})

test('the messages are the fixtures bytes, written and read', () => {
  for (const c of fixtures.store) {
    expect(encodeSync({ i: c.i, t: c.t, v: c.v, d: c.d })).toBe(c.text)
    const back = decodeSync(c.text)
    expect(back && encodeSync(back)).toBe(c.text)
    expect(PUBSUB_STORE_TOPIC + c.id).toStartWith('fyrqo:store:')
  }
  for (const c of fixtures.relay) {
    expect(encodeRelay({ i: c.i, r: c.r, m: c.m })).toBe(c.text)
    expect(decodeRelay(c.text)).toEqual({ i: c.i, r: c.r, m: c.m })
    expect(PUBSUB_CHANNEL_TOPIC + c.channel).toBe('fyrqo:ch:chat')
  }
  expect(decodeRelay('{"f":1,"i":"a","r":1,"m":"{}"}')).toBeUndefined()
  expect(decodeSync('{"f":1,"i":"a","t":1,"v":1,"d":["not an object"]}')).toBeUndefined()
})
