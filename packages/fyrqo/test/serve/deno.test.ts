/**
 * The Deno start command of the guide, run as it is written there, on one core and on all of them, and what Deno's own
 * server does with an answer.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { HEALTH_PATH } from '#config/defaults'
import { endProcesses, RUNTIMES, serveProcess } from './processes.ts'

afterAll(endProcesses)

const guide = readFileSync(join(import.meta.dir, '../../../../docs/guide/deployment.md'), 'utf8')
/** The command, up to the server's file. */
const documented = /`(deno run [^`]*) dist\/deno\/server\.js`/.exec(guide)?.[1]?.split(' ') ?? []

const cores = availableParallelism()
/** What a one-core machine gives a process, where there is a way to ask for it. */
const ONE_CORE = Bun.which('taskset') ? [['one core', ['taskset', '-c', '0'], 1] as const] : []
const MACHINES = [['every core', [], cores] as const, ...ONE_CORE]

describe.if(process.platform === 'linux' && RUNTIMES.includes('deno'))('the start command', () => {
  test.each(MACHINES)(
    'of the guide, on %s: a thread for each',
    async (_, on, count) => {
      const server = await serveProcess(
        'deno',
        "async () => new Response('ok')",
        {},
        { run: [...on, ...documented] },
      )
      expect((await server.pids(count)).size).toBe(count)
      expect(server.log()).not.toMatch(/fail|--unstable-net/)
      server.signalAll('SIGTERM')
      expect(await server.exited).toBe(0)
    },
    30_000,
  )

  test.each(MACHINES)(
    'without `--unstable-net`, on %s: one thread',
    async (_, on, count) => {
      const run = [...on, ...documented.filter((flag) => flag !== '--unstable-net')]
      for (const options of [{}, { workers: 4 }]) {
        const server = await serveProcess('deno', "async () => new Response('ok')", options, {
          run,
        })
        expect((await server.pids(1)).size).toBe(1)
        // It says how to use the others, when there are any.
        const more = count > 1 || 'workers' in options
        expect(server.log().includes('--unstable-net')).toBe(more)
        server.signalAll('SIGTERM')
        expect(await server.exited).toBe(0)
      }
    },
    30_000,
  )
})

/**
 * Asks the port it is given three things on one HTTP/2 connection, and prints the answers. It is Node's client, which
 * ends the whole connection when an answer to `HEAD` has a body; Bun's lets that pass.
 */
const NODE_CLIENT = `
const session = require('node:http2').connect('http://127.0.0.1:' + process.argv[1])
session.on('error', () => {})
const ask = (method, path) => new Promise((resolve) => {
  let answer = ''
  const stream = session.request({ ':method': method, ':path': path })
  stream.on('response', (headers) => { answer = headers[':status'] + ' ' }).on('data', (data) => { answer += data })
  stream.on('error', () => {}).on('close', () => resolve(answer))
})
void (async () => {
  const asked = [ask('GET', '/slow'), ask('HEAD', '${HEALTH_PATH}'), ask('HEAD', '/fails')]
  process.stdout.write(JSON.stringify(await Promise.all(asked)))
  process.exit()
})()`

describe.if(RUNTIMES.includes('deno') && RUNTIMES.includes('node'))('an answer to HEAD', () => {
  // The server's own answers, which the app has no part in: the health check, and the 500 for an app that throws.
  test('over HTTP/2 leaves the connection to its other requests', async () => {
    const app = `async (request) => {
      if (!request.url.endsWith('/slow')) throw new Error('this test wants an app that fails')
      await sleep(500)
      return new Response('slow')
    }`
    const server = await serveProcess('deno', app, { workers: 1, health: true })
    expect((await server.pids(1)).size).toBe(1)
    const client = Bun.spawn(['node', '-e', NODE_CLIENT, String(server.port)], { stdout: 'pipe' })
    expect(await new Response(client.stdout).json()).toEqual(['200 slow', '200 ', '500 '])
    server.signalAll('SIGTERM')
    expect(await server.exited).toBe(0)
  }, 30_000)
})

describe.if(RUNTIMES.includes('deno'))('one request', () => {
  /** The status of the answer to a request as it is written here. */
  const status = (port: number, head: string): Promise<string> =>
    new Promise((resolve) => {
      let answer = ''
      const socket = connect(port, '127.0.0.1', () =>
        socket.write(`${head}Connection: close\r\n\r\n`),
      )
      socket.on('data', (data) => (answer += data)).on('error', () => {})
      socket.on('close', () => resolve(answer.split(' ')[1] ?? 'none'))
    })

  test('gets the status that the other servers give', async () => {
    const app = `async (request) => {
      const code = new URL(request.url).searchParams.get('code')
      return new Response('ok', { headers: { 'x-text': 'a' + String.fromCharCode(Number(code ?? 98)) } })
    }`
    const server = await serveProcess('deno', app, { workers: 1 })
    expect((await server.pids(1)).size).toBe(1)
    const get = (target: string, host = 'localhost'): Promise<string> =>
      status(server.port, `GET ${target} HTTP/1.1\r\nHost: ${host}\r\n`)
    // As Node and Rust answer a header that HTTP can't carry.
    for (const code of [1, 31, 127]) expect(await get(`/?code=${code}`)).toBe('500')
    for (const code of [9, 98, 233]) expect(await get(`/?code=${code}`)).toBe('200')
    for (const host of ['x/admin?', '[::1]/admin?', 'a@b', ''])
      expect(await get('/public', host)).toBe('400')
    expect(await get('/public', 'ok.test:8080')).toBe('200')
    server.signalAll('SIGTERM')
    expect(await server.exited).toBe(0)
  }, 30_000)
})

describe.if(RUNTIMES.includes('deno'))('a channel', () => {
  const server = join(import.meta.dir, '../../src/server/index.ts')
  // Deno closes the request of an opened WebSocket: a step that reads its headers after that ends the connection.
  test('opens over WebSocket', async () => {
    const app = `(await import(${JSON.stringify(server)})).createHandler({
      routes: [],
      manifest: { islands: {}, loader: '' },
      channels: { box: { echo: (_, data) => data } },
    })`
    const running = await serveProcess('deno', app, { workers: 1 })
    expect((await running.pids(1)).size).toBe(1)
    const ws = new WebSocket(`ws://127.0.0.1:${running.port}/_fyrqo/ch/box`)
    const first = new Promise<string>((resolve) => {
      ws.onmessage = ({ data }) => resolve(String(data))
    })
    expect(await Promise.race([first, Bun.sleep(5000)])).toContain('"t":"hello"')
    ws.close()
    running.signalAll('SIGTERM')
    expect(await running.exited).toBe(0)
  }, 30_000)
})
