/**
 * Many visitors at once at a server in Duoryn (`duoryn-suite.ts`): requests that wait, streams that stay open, and
 * endpoints that never end or crash. What the program answers itself goes on beside all of them, and there is a limit.
 */
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { createConnection, type Socket } from 'node:net'
import { availableParallelism } from 'node:os'
import { DUORYN_KEPT } from '../../packages/fyrqo/src/config/defaults/duoryn.ts'
import { availableCpu } from '../../packages/fyrqo/src/serve/hosts/allowance.ts'
import { frontWorkers } from '../../packages/fyrqo/src/serve/hosts/duoryn.ts'

/** `duoryn.waiting` of the app. */
export const WAITING = 1600
/** How many requests the program computes at once on this machine. */
const WORKERS = frontWorkers(availableCpu(availableParallelism()))

/** Routes for these tests. All but the last are compiled. */
export const LOAD_FILES = {
  'src/routes/api/endless/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = () => {
  let n = 0
  while (n >= 0) n = (n + 1) % 1000
  return json(n)
}\n`,
  'src/routes/api/deep/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
const deeper = (n: number): number => (n < 0 ? 0 : deeper(n + 1) + 1)
export const GET: EndpointHandler = () => json(deeper(1))\n`,
  'src/routes/api/new/+server.ts': `import { type EndpointHandler, json } from 'fyrqo/server'
export const GET: EndpointHandler = () => json('new')\n`,
  'src/routes/api/open/+server.ts': `export const GET = () => new Response(
  new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('data: open\\n\\n')) }),
  { headers: { 'content-type': 'text/event-stream' } },
)\n`,
}

interface Visit {
  socket: Socket
  got: () => string
  /** All of the answer, once the connection has ended, and after how many milliseconds. */
  whole: Promise<{ text: string; ms: number }>
}

/** Asks for `path` over `count` connections of their own. */
function visits(url: string, count: number, path: string): Visit[] {
  const port = Number(new URL(url).port)
  const from = performance.now()
  return Array.from({ length: count }, () => {
    const socket = createConnection(port, '127.0.0.1')
    socket.write(`GET ${path} HTTP/1.1\r\nhost: a\r\nconnection: close\r\n\r\n`)
    let text = ''
    socket.on('data', (data) => (text += data))
    const whole = new Promise<{ text: string; ms: number }>((done, failed) => {
      socket.on('close', () => done({ text, ms: performance.now() - from }))
      socket.on('error', failed)
    })
    return { socket, got: () => text, whole }
  })
}

/** 50 small answers of the program, one after the other, on new connections: the milliseconds of all together. */
async function small(url: string): Promise<number> {
  const from = performance.now()
  for (let i = 0; i < 50; i++)
    expect((await fetch(`${url}/api/hello`, { keepalive: false })).status).toBe(200)
  return performance.now() - from
}

/** How many processes the program has now. */
const processes = (program: number): number =>
  readFileSync(`/proc/${program}/task/${program}/children`, 'utf8').trim().split(' ').length

interface Started {
  url: string
  said: () => string
}

/** `start`: a server of its own, with these arguments. `programOf`: the process of its program. */
export function loadTests<S extends Started>(
  start: (...args: string[]) => Promise<S>,
  programOf: (server: S) => number,
  until: (is: () => boolean | Promise<boolean>, what: string) => Promise<void>,
  /** No process of the program waits for the JavaScript. */
  lanes: boolean,
): void {
  test('slow JavaScript holds up no compiled route, and what is too much is refused at once', async () => {
    const server = await start()
    const { url } = server
    const some = visits(url, 400, '/api/slow')
    await Bun.sleep(300)
    // Long before the slow ones have their answer, which takes 900 ms.
    expect(await small(url)).toBeLessThan(500)
    for (const { text } of await Promise.all(some.map(({ whole }) => whole)))
      expect(text).toEndWith('late')

    // What `waitLimit` allows, and the workers. The app's own limit comes before, but lets those pass that ask at the
    // same moment, and on a slow machine these are many.
    const most = WAITING + WAITING / DUORYN_KEPT + 3 * WORKERS
    const over = 100
    const more = visits(url, most + over, '/api/slow?long')
    await Bun.sleep(1500)
    expect(await small(url)).toBeLessThan(1000)
    expect(processes(programOf(server))).toBeLessThanOrEqual(most)
    const answers = await Promise.all(more.map(({ whole }) => whole))
    const refused = answers.filter(({ text }) => text.startsWith('HTTP/1.1 503'))
    expect(refused.length).toBeGreaterThanOrEqual(over)
    for (const { text, ms } of refused) {
      expect(text.toLowerCase()).toContain('retry-after: 1')
      // The others have to wait for 4 seconds.
      expect(ms).toBeLessThan(3500)
    }
    expect(answers.filter(({ text }) => text.endsWith('late')).length).toBe(
      answers.length - refused.length,
    )
    // And then it goes on as before.
    expect((await fetch(`${url}/api/who`)).status).toBe(200)
  }, 60_000)

  test('a thousand open streams leave the program free, and their end gives the memory back', async () => {
    const server = await start()
    const program = programOf(server)
    const streams = visits(server.url, 1000, '/api/open')
    await until(() => streams.every(({ got }) => got().includes('data: open')), 'all are open')
    expect(await small(server.url)).toBeLessThan(500)
    if (lanes) expect(processes(program)).toBeLessThan(WORKERS + 50)
    else expect(processes(program)).toBeGreaterThan(1000)
    for (const { socket } of streams) socket.destroy()
    // It ends what it needs no more by and by.
    for (let i = 0; processes(program) > WORKERS + 10; i++) {
      if (i > 60) throw new Error(`${processes(program)} processes are left`)
      await Bun.sleep(500)
    }
  }, 60_000)

  test('on a full machine new requests wait or are refused, and what runs goes on', async () => {
    /** What 200 visitors get in a time, who ask again as soon as they have an answer. */
    const asked = async (url: string): Promise<Map<number, number>> => {
      const seen = new Map<number, number>()
      const end = performance.now() + 2000
      const visitor = async (): Promise<void> => {
        while (performance.now() < end) {
          const answer = await fetch(`${url}/api/hello`)
          await answer.text()
          seen.set(answer.status, (seen.get(answer.status) ?? 0) + 1)
          if (answer.status !== 503) continue
          expect(answer.headers.get('retry-after')).toBe('1')
          await Bun.sleep(20)
        }
      }
      await Promise.all(Array.from({ length: 200 }, visitor))
      return seen
    }
    const without = await asked((await start('--usage=full')).url)
    expect([...without.keys()]).toEqual([200])
    // One part of a hundred is less than these visitors need.
    const { url } = await start('--usage=1%')
    const [stream] = visits(url, 1, '/api/open')
    await until(() => stream?.got().includes('data: open') === true, 'the stream is open')
    const seen = await asked(url)
    // Whether some wait for too long and are refused depends on how fast the machine is. That they wait does not.
    expect([...seen.keys()].filter((status) => status !== 200 && status !== 503)).toEqual([])
    expect(seen.get(200) ?? 0).toBeGreaterThan(0)
    expect(seen.get(200) ?? 0).toBeLessThan((without.get(200) ?? 0) / 2)
    expect(stream?.socket.closed).toBe(false)
    stream?.socket.destroy()
    // Nobody has to start it again.
    await until(async () => (await fetch(`${url}/api/hello`)).ok, 'it answers as before')
  }, 30_000)

  test('endpoints that never end or crash stop no other request', async () => {
    const server = await start()
    // Far more than there is room for: some run until their time is over, and the others wait for `server.queueTime`.
    const endless = visits(server.url, 2 * WORKERS, '/api/endless')
    await Bun.sleep(1000)
    expect(await small(server.url)).toBeLessThan(1000)
    // No first request waits behind them: neither those of a route that is new to the program, whose first answer says that
    // it is quick, nor those that the JavaScript answers.
    for (const path of ['/api/new', '/api/who']) {
      const first = await Promise.all(visits(server.url, 20, path).map(({ whole }) => whole))
      for (const { text, ms } of first) {
        expect(text).toStartWith('HTTP/1.1 200')
        expect(ms).toBeLessThan(1000)
      }
    }
    expect((await fetch(`${server.url}/api/deep`)).status).toBe(500)
    expect((await fetch(`${server.url}/api/who`)).status).toBe(200)
    const ends = await Promise.all(endless.map(({ whole }) => whole))
    expect(ends.filter(({ text }) => text.startsWith('HTTP/1.1 504')).length).toBeGreaterThan(0)
    for (const { text } of ends) expect(text).toMatch(/^HTTP\/1\.1 (504|503.*\nretry-after: 1\r)/is)
    expect(server.said()).toContain('GET /api/endless took longer than its timeLimit')
    expect(await small(server.url)).toBeLessThan(500)
  }, 60_000)
}
