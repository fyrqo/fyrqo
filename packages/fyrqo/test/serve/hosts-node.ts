// Runs in real Node: a request that names its host twice, or a host that is none, is refused.
import assert from 'node:assert/strict'
import { connect } from 'node:net'
import { serveNode } from '../../src/serve/hosts/node.ts'

const app = (request: Request): Response => new Response(new URL(request.url).host)
const server = await serveNode(app, { port: 0, host: '127.0.0.1', reserve: 0 })
const { port } = new URL(server.url)

/** The status and the text of the answer to these lines. */
function ask(...lines: string[]): Promise<string[]> {
  const { promise, resolve, reject } = Promise.withResolvers<string[]>()
  let got = ''
  const socket = connect(Number(port), '127.0.0.1', () =>
    socket.write(`${[...lines, 'Connection: close'].join('\r\n')}\r\n\r\n`),
  )
  socket.setEncoding('utf8')
  socket.on('data', (part) => {
    got += part
  })
  socket.on('error', reject)
  socket.on('close', () =>
    resolve([got.split(' ')[1] ?? '', got.slice(got.indexOf('\r\n\r\n') + 4)]),
  )
  return promise
}
const GET = 'GET / HTTP/1.1'
for (const line of ['Host: a.test', 'host: a.test', 'HOST:a.test'])
  assert.deepEqual(await ask(GET, line), ['200', 'a.test'])
// Twice: a host that was right before is known, one that was refused is not.
for (const lines of [
  ['Host: a.test', 'Host: b.test'],
  ['Host: a.test', 'Host: a.test'],
  ['Host: a.test', 'X-Other: 1', 'host: b.test'],
  ['Host: ', 'Host: b.test'],
  ['Host: a.test', 'Host: '],
  ['Host: a.test, b.test'],
  ['Host: a.test,b.test'],
  ['Host: a.test/b'],
  ['Host: a@b.test'],
])
  for (const _ of [1, 2]) assert.equal((await ask(GET, ...lines))[0], '400', lines.join(' | '))
assert.equal((await ask('GET http://c.test/ HTTP/1.1', 'Host: a.test', 'Host: b.test'))[0], '400')
await server.stop()
