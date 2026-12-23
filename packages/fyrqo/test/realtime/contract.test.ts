import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { type Schema, s } from '../../src/openapi/index.ts'
import { comparison } from '../../src/realtime/check.ts'
import { type Conn, channel, contractSchemas, unhandled } from '../../src/realtime/index.ts'
import type { ServerFrame } from '../../src/realtime/protocol.ts'
import { type ChannelModule, open, resetChannels } from '../../src/realtime/server.ts'

const item = s.object({ id: s.integer() })
const contract = channel({
  client: { read: item },
  server: { item, gone: item.optional(), at: s.string() },
  rpc: {
    list: { input: s.object({ limit: s.integer() }), output: s.array(item) },
    latest: { input: s.string().optional(), output: item.optional() },
  },
})

const errors = spyOn(console, 'error')
afterEach(() => {
  resetChannels()
  errors.mockReset()
})
const logged = () => errors.mock.calls.map((call) => call.join(' '))

/** One client of `mod`, and what it hears after its hello. */
async function client(mod: ChannelModule, asked = true) {
  const compared = comparison(asked, 'news', mod.contract)
  const url = new URL('http://localhost/_fyrqo/ch/news')
  const session = await open('news', mod, {}, url, undefined, undefined, { comparison: compared })
  if (session instanceof Response) throw new Error(await session.text())
  const heard: ServerFrame[] = []
  session.attach((text) => heard.push(JSON.parse(text)))
  heard.shift()
  return { heard, ask: (frame: object) => session.receive(JSON.stringify(frame), 1000) }
}
const call = (m: string, d?: unknown) => ({ t: 'rpc', id: 1, m, d })

test('a check that throws fails its message only, and the log says why', async () => {
  // No regular expression: the check finds out when the first message comes.
  const odd = s.string().pattern('(')
  errors.mockImplementation(() => {})
  const { heard, ask } = await client({
    contract: channel({
      client: { say: odd },
      rpc: {
        ask: { input: odd, output: s.string() },
        now: { input: s.string().optional(), output: s.string() },
      },
    }),
    say() {},
    ask() {},
    now: () => 'still here',
  })
  await ask({ t: 'emit', e: 'say', d: 'x' })
  await ask(call('ask', 'x'))
  await ask(call('now'))
  const problem = { type: 'about:blank', title: 'Internal Server Error', status: 500 }
  expect(heard).toEqual([
    { t: 'error', problem },
    { t: 'error', id: 1, problem },
    { t: 'rpc', id: 1, d: 'still here' },
  ])
  expect(logged()).toHaveLength(2)
  for (const line of logged()) expect(line).toContain('Invalid regular expression')
})

describe('what a channel sends, compared with its contract', () => {
  test('a reply that differs fails the call and names the fields, as an endpoint does', async () => {
    const { heard, ask } = await client({ contract, list: () => [{ id: 1 }, { id: 'two' }] })
    await ask(call('list', { limit: 2 }))
    const detail = 'The reply to "list" of channel news does not match its schema.'
    const errors = [{ path: '/1/id', message: 'Expected integer' }]
    expect(heard).toEqual([
      {
        t: 'error',
        id: 1,
        problem: {
          type: 'about:blank',
          title: 'Internal Server Error',
          status: 500,
          detail,
          errors,
        },
      },
    ])
    expect(logged()).toEqual([`[fyrqo] ${detail}\n  /1/id: Expected integer`])
  })

  test('a right one, and nothing where that may be, go out', async () => {
    const { heard, ask } = await client({ contract, list: () => [{ id: 1 }], latest: () => {} })
    await ask(call('list', { limit: 2 }))
    await ask(call('latest'))
    expect(heard).toEqual([
      { t: 'rpc', id: 1, d: [{ id: 1 }] },
      { t: 'rpc', id: 1, d: null },
    ])
    expect(logged()).toEqual([])
  })

  test('an event that differs goes out, and the log says what is wrong with it', async () => {
    const { heard, ask } = await client({
      contract,
      async read(conn: Conn) {
        conn.join('all')
        conn.emit('itm', { id: 1 })
        conn.to('all').emit('item', { id: 'x' })
        conn.broadcast('item')
        conn.broadcast('gone')
        // As the client gets it: a date is its text.
        conn.emit('at', new Date(0))
      },
    })
    await ask({ t: 'emit', e: 'read', d: { id: 1 } })
    await Bun.sleep(0)
    expect(heard).toEqual([
      { t: 'emit', e: 'itm', d: { id: 1 } },
      { t: 'emit', e: 'item', d: { id: 'x' } },
      { t: 'emit', e: 'item', d: null },
      { t: 'emit', e: 'gone', d: null },
      { t: 'emit', e: 'at', d: '1970-01-01T00:00:00.000Z' },
    ])
    const wrong = '[fyrqo] The event "item" of channel news does not match its schema.'
    expect(logged()).toEqual([
      '[fyrqo] Channel news sends "itm", an event its contract does not name.',
      `${wrong}\n  /id: Expected integer`,
      `${wrong}\n  /: Expected object`,
    ])
  })

  test('nothing is compared unless asked, nor without a contract', async () => {
    const list = () => ['no']
    const production = await client({ contract, list }, false)
    await production.ask(call('list', { limit: 1 }))
    const free = await client({ list })
    await free.ask(call('list'))
    expect([...production.heard, ...free.heard]).toEqual([
      { t: 'rpc', id: 1, d: ['no'] },
      { t: 'rpc', id: 1, d: ['no'] },
    ])
    expect(logged()).toEqual([])
  })
})

test('the build knows what a contract names and nobody handles', () => {
  const handled = { contract, read() {}, list: () => [], latest: 'today' }
  expect(unhandled(handled)).toEqual(['latest'])
  expect(unhandled({ red() {} })).toEqual([])
  // The channel's own functions take no messages.
  const own = channel({ client: { join: s.string(), read: item } })
  expect(unhandled({ contract: own, join() {}, read() {} })).toEqual(['join'])
})

test('the schemas of what is sent go to the Rust runtime when it compares them', () => {
  const json = (schema: Schema<unknown>) => schema.toJsonSchema()
  expect(contractSchemas(contract)).not.toHaveProperty('sent')
  expect(contractSchemas(contract, true).sent).toEqual({
    events: { item: json(item), gone: json(item.optional()), at: { type: 'string' } },
    replies: { list: json(s.array(item)), latest: json(item.optional()) },
    eventsOptional: ['gone'],
    repliesOptional: ['latest'],
  })
})
