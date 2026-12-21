import { expect, test } from 'bun:test'
import { contract, s, unaryRpc } from '#openapi'
import fixture from '../../../../crates/fyrqo/tests/fixtures/rpc.json'
import { parseFrame } from '../../src/realtime/index.ts'

const schema = s.object({
  text: s.string(),
  flag: s.boolean(),
  scores: s.array(s.integer()),
  child: s.object({ scale: s.number() }),
})
const endpoint = contract({
  method: 'POST',
  path: fixture.descriptor.path,
  body: schema,
  responses: { 200: schema },
})
const rpc = unaryRpc(endpoint, {
  maxBytes: fixture.descriptor.maxBytes,
  maxValues: fixture.descriptor.maxValues,
})

test('every truncated JSON, Connect protobuf and unary gRPC request stops before dispatch', async () => {
  for (const [type, body] of [
    ['application/json', new TextEncoder().encode(JSON.stringify(fixture.value))],
    ['application/proto', Uint8Array.from(fixture.packed)],
    ['application/grpc', Uint8Array.from([0, 0, 0, 0, fixture.packed.length, ...fixture.packed])],
  ] as const) {
    let calls = 0
    for (let size = 0; size <= body.length; size++) {
      const request = new Request('https://example.org/test.Echo/Send', {
        method: 'POST',
        headers: { 'content-type': type, 'connect-protocol-version': '1' },
        body: body.slice(0, size),
      })
      const result = await rpc.handle(request, (input) => {
        calls++
        return input
      })
      const complete = size === body.length
      if (type === 'application/grpc')
        expect(result.headers.get('grpc-status')).toBe(complete ? '0' : '3')
      else expect(result.status).toBe(complete ? 200 : 400)
      expect(calls).toBe(complete ? 1 : 0)
      await result.body?.cancel()
    }
  }
})

test('the channel decoder accepts only a complete WebSocket or SSE request frame', () => {
  for (const text of [
    '{"t":"ping"}',
    '{"t":"emit","e":"sample","d":false}',
    '{"t":"rpc","id":0,"m":"count","d":[1,2]}',
  ]) {
    for (let i = 0; i < text.length; i++) expect(parseFrame(text.slice(0, i))).toBeNull()
    expect(parseFrame(text)).toEqual(JSON.parse(text))
  }
})
