// Runs in real Node. Its HTTP/2 client verifies wire framing and the distinction between initial and trailing headers.
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { connect, constants, createServer } from 'node:http2'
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
const over = new EventEmitter()
const server = createServer(async (req, res) => {
  const made = toRequest(req, res)
  assert(made)
  const large = req.url === '/large'
  const answer = large ? new Response(new Uint8Array(20_000_000)) : await app(made.request)
  await writeResponse(answer, res, false)
  if (large) over.emit('over')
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
  // A client that leaves in the middle of a large answer: the server is done with it, and waits for nothing more.
  const left = client.request({ ':path': '/large' })
  left.on('error', () => {})
  await once(left, 'data')
  left.close(constants.NGHTTP2_CANCEL)
  await once(over, 'over')
} finally {
  client.close()
  server.close()
}
