/** A client that has reset its connection before the server looks at its request: nothing runs for it. */
import { afterAll, describe, expect, test } from 'bun:test'
import { connect } from 'node:net'
import { endProcesses, RUNTIMES, serveProcess, until } from './processes.ts'

afterAll(endProcesses)

const app = `(request, platform) => {
  console.log('ran for ' + platform.clientAddress + ';')
  return new Response('hello')
}`

/** Sends a request and resets the connection right behind it. */
const reset = (port: number): Promise<void> =>
  new Promise((done) => {
    const socket = connect(port, '127.0.0.1', () =>
      socket.write(
        'GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Forwarded-For: 192.0.2.1\r\n\r\n',
        () => {
          socket.resetAndDestroy()
          done()
        },
      ),
    )
    socket.on('error', () => done())
  })

describe.each([...RUNTIMES])('a client that is gone on %s', (runtime) => {
  test.each([false, 1])(
    'has no request without its address (trustProxy %p)',
    async (trustProxy) => {
      const server = await serveProcess(runtime, app, { workers: 1, trustProxy })
      await server.pids(1)
      for (let i = 0; i < 20; i++) await reset(server.port)
      const headers = { 'x-forwarded-for': '192.0.2.2' }
      expect(await (await fetch(server.url, { headers })).text()).toBe('hello')
      const seen = (): string[] =>
        [...server.log().matchAll(/ran for (.*?);/g)].map((m) => `${m[1]}`)
      const own = trustProxy ? '192.0.2.2' : '127.0.0.1'
      expect(await until(() => seen().includes(own))).toBe(true)
      const known = trustProxy ? ['192.0.2.1', '192.0.2.2'] : ['127.0.0.1']
      expect(seen().filter((address) => !known.includes(address))).toEqual([])
    },
    30_000,
  )
})
