/** How several workers stop, on real processes: what is in flight finishes, however often a signal comes. */
import { afterAll, describe, expect, test } from 'bun:test'
import { endProcesses, RUNTIMES, serveProcess, until } from './processes.ts'

afterAll(endProcesses)

/** A slow answer, a stream, an echoing WebSocket, and a line when `onStop` runs. */
const APP = `Object.assign(
  async (request, platform) => {
    const { pathname } = new URL(request.url)
    if (pathname === '/ws') {
      const { socket, response } = platform.upgradeWebSocket(request)
      socket.addEventListener('message', (e) => socket.send('echo ' + e.data))
      return response
    }
    if (pathname === '/stream') {
      let i = 0
      const body = new ReadableStream({
        async pull(c) {
          await sleep(100)
          c.enqueue(new TextEncoder().encode('line ' + i + '\\n'))
          if (++i === 12) c.close()
        },
      })
      return new Response(body, { headers: { 'content-type': 'text/plain', 'x-accel-buffering': 'no' } })
    }
    if (pathname === '/stop') {
      void globalThis.running.stop()
      return new Response('stopping')
    }
    await sleep(Number(new URL(request.url).searchParams.get('ms') ?? 0))
    return new Response('finished')
  },
  { start: async () => {}, stop: async () => console.log('onStop ran in ' + me) },
)`

const lines = Array.from({ length: 12 }, (_, i) => `line ${i}\n`).join('')

/** An answer's text, or how the request failed. */
const answer = (url: string): Promise<string> =>
  fetch(url, { headers: { connection: 'close' } }).then(
    (r) => r.text(),
    (e) => `failed: ${e}`,
  )

/** Whether a process is still there. */
const lives = (pid: string): boolean => {
  try {
    return process.kill(Number.parseInt(pid, 10), 0)
  } catch {
    return false
  }
}

/** An open WebSocket and what it received. */
async function openSocket(url: string) {
  const got: string[] = []
  const socket = new WebSocket(url)
  const opened = Promise.withResolvers<void>()
  socket.onopen = () => opened.resolve()
  socket.onerror = () => opened.reject(new Error('the WebSocket did not open'))
  socket.onmessage = (e) => got.push(String(e.data))
  socket.onclose = (e) => got.push(`closed ${e.code}`)
  await opened.promise
  return { got, socket }
}

describe.if(process.platform === 'linux').each([...RUNTIMES])(
  'a server with workers on %s',
  (runtime) => {
    test('signals sent to every process, again and again, cut nothing in flight', async () => {
      const server = await serveProcess(runtime, APP, { workers: 2, shutdown: { timeout: 4000 } })
      const workers = await server.pids(2)
      expect(workers.size).toBe(2)
      const slow = Array.from({ length: 8 }, () => answer(`${server.url}/?ms=1500`))
      const stream = answer(`${server.url}/stream`)
      const { got, socket } = await openSocket(`ws://127.0.0.1:${server.port}/ws`)
      await Bun.sleep(300)
      // A service manager signals the whole group, and the supervisor then asks its workers too.
      server.signalAll('SIGTERM')
      await Bun.sleep(200)
      server.signalAll('SIGTERM')
      server.signalAll('SIGINT')
      await Bun.sleep(200)
      server.signalAll('SIGINT')
      await Bun.sleep(100)
      socket.send('still here')
      expect(await until(() => got.length > 0, 1000)).toBe(true)
      // `Deno.serve` tells its WebSockets "going away" as soon as it stops.
      expect(got).toEqual([runtime === 'deno' ? 'closed 1001' : 'echo still here'])
      expect(await Promise.all(slow)).toEqual(slow.map(() => 'finished'))
      expect(await stream).toBe(lines)
      expect(await server.exited).toBe(0)
      for (const pid of workers) expect(server.log()).toContain(`onStop ran in ${pid}`)
    }, 30_000)

    test('at a terminal, only a second Ctrl+C ends it at once, and all its processes', async () => {
      const server = await serveProcess(runtime, APP, { workers: 2 }, { terminal: true })
      const workers = await server.pids(2)
      expect(workers.size).toBe(2)
      const slow = answer(`${server.url}/?ms=1000`)
      const endless = answer(`${server.url}/?ms=60000`)
      await Bun.sleep(300)
      server.ctrlC()
      // The same key press again: the command that started a server passes on what the terminal sent to both.
      await Bun.sleep(50)
      server.signalAll('SIGINT')
      expect(await slow).toBe('finished')
      // The one with the endless request; another may have nothing left to do.
      expect([...workers].some(lives)).toBe(true)
      const pressed = performance.now()
      server.ctrlC()
      expect(await server.exited).toBe(130)
      expect(performance.now() - pressed).toBeLessThan(2000)
      expect(await endless).toStartWith('failed: ')
      expect(await until(() => ![...workers].some(lives), 2000)).toBe(true)
    }, 30_000)

    test('its workers finish too when they have no handler for SIGTERM', async () => {
      const options = { workers: 2, shutdown: { signals: ['SIGINT'], timeout: 4000 } }
      const server = await serveProcess(runtime, APP, options)
      expect((await server.pids(2)).size).toBe(2)
      const slow = Array.from({ length: 6 }, () => answer(`${server.url}/?ms=800`))
      await Bun.sleep(300)
      process.kill(server.pid, 'SIGINT')
      expect(await Promise.all(slow)).toEqual(slow.map(() => 'finished'))
      expect(await server.exited).toBe(0)
    }, 30_000)

    test('a signal during a stop that the app began is no second stop', async () => {
      const server = await serveProcess(runtime, APP, { workers: 1, shutdown: { timeout: 4000 } })
      expect((await server.pids(1)).size).toBe(1)
      const slow = answer(`${server.url}/?ms=1000`)
      await Bun.sleep(200)
      expect(await answer(`${server.url}/stop`)).toBe('stopping')
      await Bun.sleep(100)
      server.signalAll('SIGTERM')
      expect(await slow).toBe('finished')
      expect(await server.exited).toBe(0)
      expect(server.log().match(/onStop ran/g)).toHaveLength(1)
    }, 30_000)
  },
)
