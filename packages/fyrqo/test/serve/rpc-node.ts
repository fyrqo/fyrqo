// Runs in real Node. Its HTTP/2 client verifies wire framing and the distinction between initial and trailing headers.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { connect, createServer } from 'node:http2'
import { contract, s, unaryRpc } from '../../src/openapi/index.ts'
import { toRequest, writeResponse } from '../../src/serve/hosts/node.ts'
import { createHandler } from '../../src/server/index.ts'

const schema = s.object({ value: s.string() })
const path = '/Echo/Send'
const rpc = unaryRpc(contract({ method: 'POST', path, body: schema, responses: { 200: schema } }))
const app = createHandler({
  routes: [
    {
      id: path,
      pattern: path,
      layouts: [],
      endpoint: { POST: rpc.implement((_ctx, value) => value) },
    },
  ],
  manifest: { islands: {}, loader: '' },
})
const server = createServer(async (req, res) => {
  const request = toRequest(req, res)
  assert(request)
  const answer = await app(request)
  await writeResponse(answer, res, false)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const address = server.address()
assert(address && typeof address !== 'string')
const client = connect(`http://127.0.0.1:${address.port}`)
try {
  // One length-delimited field with "ok". A second call has an invalid gRPC length.
  const message = Buffer.from([0, 0, 0, 0, 4, 10, 2, 111, 107])
  for (const valid of [true, false]) {
    const stream = client.request({
      ':path': path,
      ':method': 'POST',
      te: 'trailers',
      'content-type': 'application/grpc',
    })
    let status: number | undefined
    let initial: string | string[] | undefined
    let trailers: string | string[] | undefined
    const data: Buffer[] = []
    stream.on('response', (headers) => {
      status = headers[':status']
      initial = headers['grpc-status']
    })
    stream.on('trailers', (headers) => {
      trailers = headers['grpc-status']
    })
    stream.on('data', (chunk) => data.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk))
    stream.end(valid ? message : message.subarray(0, 6))
    await once(stream, 'end')
    assert.equal(status, 200)
    assert.equal(initial, valid ? undefined : '3')
    assert.equal(trailers, valid ? '0' : undefined)
    assert.deepEqual(Buffer.concat(data), valid ? message : Buffer.alloc(0))
  }
} finally {
  client.close()
  server.close()
}
