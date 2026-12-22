import { expect, test } from 'bun:test'
import { s } from '#openapi'
import { asyncapiDocument, CHANNEL_PREFIX, channel } from '../../src/realtime/index.ts'

const info = { title: 'Events', version: '1' }

test('AsyncAPI describes the wire frames and directions of events, RPC calls and correlated replies', () => {
  const payload = s.object({ text: s.string().min(1) }).named('Message')
  const chat = channel({
    client: { say: payload, typing: s.boolean().optional() },
    server: { say: payload },
    rpc: { count: { input: s.string(), output: s.integer() } },
  })
  const doc = asyncapiDocument({ chat }, info)
  expect(doc.asyncapi).toBe('3.0.0')
  expect(doc.defaultContentType).toBe('application/json')
  expect(doc.info).toEqual(info)
  const messages = doc.channels['channel.chat']?.messages
  expect(messages?.['receive.say']?.payload).toEqual({
    type: 'object',
    required: ['t', 'e', 'd'],
    properties: { t: { const: 'emit' }, e: { const: 'say' }, d: payload.toJsonSchema() },
  })
  expect(messages?.['receive.typing']?.payload.required).toEqual(['t', 'e'])
  expect(doc.operations['channel.chat.send.say']?.action).toBe('send')
  expect(doc.operations['channel.chat.receive.say']?.action).toBe('receive')
  const call = doc.operations['channel.chat.rpc.call.count']
  expect(call?.messages).toEqual([{ $ref: '#/channels/channel.chat/messages/rpc.call.count' }])
  expect(call?.reply?.messages).toEqual([
    { $ref: '#/channels/channel.chat/messages/rpc.result.count' },
    { $ref: '#/channels/channel.chat/messages/rpc.error' },
  ])
  expect(call?.reply?.channel).toEqual(call?.channel)
  for (const name of ['rpc.call.count', 'rpc.result.count', 'rpc.error']) {
    expect(messages?.[name]?.correlationId?.location).toBe('$message.payload#/id')
  }
  expect(messages?.['rpc.call.count']?.payload.properties).toMatchObject({
    m: { const: 'count' },
    d: { type: 'string' },
  })
  expect(messages?.['rpc.result.count']?.payload.properties).toMatchObject({
    d: { type: 'integer' },
  })
  expect(JSON.parse(JSON.stringify(doc))).toEqual(doc)
})

test('AsyncAPI emits only selected channels with deterministic, collision-free local references', () => {
  const a = channel({
    client: { 'a/b': s.string(), a_2f_b: s.string(), ['__proto__']: s.integer() },
  })
  const b = channel({ server: { 'key ~ 1': s.boolean() } })
  const doc = asyncapiDocument({ ['__proto__']: a, 'teams/東京': b }, info)
  expect(JSON.stringify(doc)).toBe(
    JSON.stringify(asyncapiDocument({ 'teams/東京': b, ['__proto__']: a }, info)),
  )
  expect(Object.values(doc.channels).map((c) => c.address)).toEqual([
    `${CHANNEL_PREFIX}__proto__`,
    CHANNEL_PREFIX + encodeURIComponent('teams/東京'),
  ])
  expect(Object.keys(doc.operations)).toHaveLength(4)
  for (const operation of Object.values(doc.operations)) {
    const name = operation.channel.$ref.slice('#/channels/'.length)
    expect(name).toMatch(/^[a-zA-Z0-9._-]+$/)
    for (const ref of operation.messages) {
      const label = ref.$ref.slice(`${operation.channel.$ref}/messages/`.length)
      expect(doc.channels[name]?.messages[label]?.name).toBe(label)
    }
  }
  expect(asyncapiDocument({}, info).channels).toEqual({})
  expect(() => asyncapiDocument({ '..': a }, info)).toThrow(RangeError)
})
