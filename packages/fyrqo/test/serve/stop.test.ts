/** How several workers stop, on real processes: what is in flight finishes, however often a signal comes. */
import { afterAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { endProcesses, RUNTIMES, serveProcess, until } from './processes.ts'

afterAll(endProcesses)

/** A slow answer, a stream, an event stream without an end, an echoing WebSocket, and a line when `onStop` runs. */
const APP = `Object.assign(
  async (request, platform) => {
    const { pathname } = new URL(request.url)
    if (pathname === '/ws') {
      const { socket, response } = platform.upgradeWebSocket(request)
      socket.addEventListener('message', (e) => socket.send('echo ' + e.data))
      return response
    }
    if (pathname === '/stream' || pathname === '/events') {
      let i = 0
      const body = new ReadableStream({
        async pull(c) {
          await sleep(100)
          c.enqueue(new TextEncoder().encode('line ' + i + '\\n'))
          if (++i !== 12 || pathname === '/events') return
          console.log('the stream ended in ' + me)
          c.close()
        },
      })
      const type = pathname === '/events' ? 'text/event-stream' : 'text/plain'
      return new Response(body, { headers: { 'content-type': type, 'x-accel-buffering': 'no' } })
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

    test('onStop waits for an answer that is still made, not for an event stream', async () => {
      const server = await serveProcess(runtime, APP, { workers: 1, shutdown: { timeout: 3000 } })
      const [pid] = await server.pids(1)
      const stream = answer(`${server.url}/stream`)
      const events = fetch(`${server.url}/events`).then((r) => r.text().catch(() => 'cut'))
      await Bun.sleep(300)
      const asked = performance.now()
      server.signalAll('SIGTERM')
      expect(await until(() => server.log().includes('onStop ran'), 2500)).toBe(true)
      expect(performance.now() - asked).toBeLessThan(1900)
      expect(server.log().match(/the stream ended in .+|onStop ran in .+/g)).toEqual([
        `the stream ended in ${pid}`,
        `onStop ran in ${pid}`,
      ])
      expect(await stream).toBe(lines)
      expect(await server.exited).toBe(0)
      expect(await events).toBe('cut')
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

/** Its plugin has started, and its own `onStart` waits for a database that does not come. */
const STARTING = `await (async () => {
  const { createHandler } = await import(${JSON.stringify(join(import.meta.dir, '../../src/server/handler.ts'))})
  const { pluginHost, serverLifecycle } = await import(${JSON.stringify(join(import.meta.dir, '../../src/server/plugins.ts'))})
  return createHandler({
    manifest: { islands: {}, loader: '' },
    routes: [],
    plugins: pluginHost([{ name: 'mail', onStart() {}, onStop: () => console.log('mail stopped') }], []),
    hooks: {
      onStart: () => (console.log('waiting'), sleep(60_000)),
      onStop: () => console.log('onStop ran'),
    },
    lifecycle: serverLifecycle,
  })
})()`

describe.each([...RUNTIMES])('a signal while onStart works on %s', (runtime) => {
  // Its own end, not the system's: the first process of a container gets none for a signal that it does not hear.
  test.each([{ workers: 1 }, { workers: 2 }, { jobs: 'only' }])(
    'ends the server at once: %j',
    async (options) => {
      const server = await serveProcess(runtime, STARTING, options)
      expect(await until(() => server.log().includes('waiting'), 10_000)).toBe(true)
      const asked = performance.now()
      server.signalAll('SIGTERM')
      expect(await server.exited).toBe(0)
      expect(performance.now() - asked).toBeLessThan(2000)
      expect(server.log()).toContain('mail stopped')
      expect(server.log()).not.toContain('onStop ran')
    },
    30_000,
  )
})

/**
 * Its workers never listen. Each calls `begin` first, once its supervisor knows of it, and `onStart` when its server
 * hears signals.
 */
const starting = (begin: string, onStart = ''): string => `await (async () => {
  const { spawn } = await import('node:child_process')
  const cluster = (await import('node:cluster')).default
  if (cluster.isWorker) { ${begin} }
  return Object.assign(() => new Response('never'), {
    start: async () => {
      console.log('waiting')
      ${onStart}
      await sleep(60_000)
    },
    stop: async () => {},
  })
})()`

/** The process that starts the workers uses `node:cluster` on these; Deno's workers are threads. */
const CLUSTERS = RUNTIMES.filter((r) => r !== 'deno')

describe.if(process.platform === 'linux').each(CLUSTERS)('workers that start on %s', (runtime) => {
  test('are gone with their process, also while their channel is still open', async () => {
    // A child of the worker holds it: the supervisor hears of the worker's end, and not yet of the channel's.
    const held = `const fd = process.channel?.fd ?? 3
      spawn('sleep', ['20'], { stdio: ['ignore', 'ignore', 'ignore', fd] })`
    const options = { workers: 2, shutdown: { timeout: 3000 } }
    const server = await serveProcess(runtime, starting(held), options)
    expect(await until(() => server.log().split('waiting').length > 2, 10_000)).toBe(true)
    const asked = performance.now()
    process.kill(server.pid, 'SIGTERM')
    expect(await server.exited).toBe(0)
    expect(performance.now() - asked).toBeLessThan(2000)
  }, 30_000)

  test('may end by the signal before their supervisor hears of its own', async () => {
    const both = `spawn('sh', ['-c', 'kill -TERM ' + process.pid + '; sleep 0.05; kill -TERM ' + process.ppid])
      await sleep(60_000)`
    const server = await serveProcess(runtime, starting(both), { workers: 2 })
    expect(await server.exited).toBe(0)
    expect(server.log()).not.toContain('before the server listened')
  }, 30_000)

  test('may end in `onStart` by the signal before their supervisor hears of its own', async () => {
    const both = `spawn('sh', ['-c', 'kill -TERM ' + process.pid + '; sleep 0.1; kill -TERM ' + process.ppid])`
    const server = await serveProcess(runtime, starting('', both), { workers: 2 })
    expect(await server.exited).toBe(0)
    expect(server.log()).not.toContain('before the server listened')
  }, 30_000)

  test('are replaced when the signal was for one of them and another listens', async () => {
    const app = `await (async () => {
      const cluster = (await import('node:cluster')).default
      if (cluster.worker?.id === 1) { process.kill(process.pid, 'SIGTERM'); await sleep(60_000) }
      return Object.assign(() => new Response('ok'), { start: async () => {}, stop: async () => {} })
    })()`
    const server = await serveProcess(runtime, app, { workers: 2, restartDelay: 10 })
    expect((await server.pids(2)).size).toBe(2)
    expect(server.log()).toContain('stopped (SIGTERM): starting another')
    process.kill(server.pid, 'SIGTERM')
    expect(await server.exited).toBe(0)
  }, 40_000)

  test('end the start when the signal was for one of them alone', async () => {
    const one = `process.kill(process.pid, 'SIGTERM'); await sleep(60_000)`
    const server = await serveProcess(runtime, starting(one), { workers: 2 })
    expect(await server.exited).toBe(1)
    expect(server.log()).toContain('a worker stopped (SIGTERM) before the server listened')
  }, 30_000)
})

describe.if(process.platform === 'linux').each(CLUSTERS)('the supervisor on %s', (runtime) => {
  test('goes on when a message to a worker that has just ended fails', async () => {
    const app = `await (async () => {
      const cluster = (await import('node:cluster')).default
      cluster.on('online', (worker) => worker.process.emit('error', new Error('write EPIPE')))
      return Object.assign(() => new Response('ok'), { start: async () => {}, stop: async () => {} })
    })()`
    const server = await serveProcess(runtime, app, { workers: 2 })
    expect((await server.pids(2)).size).toBe(2)
    expect(server.log()).not.toContain('EPIPE')
    process.kill(server.pid, 'SIGTERM')
    expect(await server.exited).toBe(0)
  }, 40_000)
})

/** A channel whose `leave` writes to a store that takes its time, one that answers late, and `onStop`. */
const CHANNEL = `await (async () => {
  const { createHandler } = await import(${JSON.stringify(join(import.meta.dir, '../../src/server/handler.ts'))})
  const { serverLifecycle } = await import(${JSON.stringify(join(import.meta.dir, '../../src/server/plugins.ts'))})
  return createHandler({
    manifest: { islands: {}, loader: '' },
    routes: [],
    hooks: { onStop: () => console.log('onStop ran') },
    lifecycle: serverLifecycle,
    channels: {
      chat: {
        async save(conn, text) {
          await sleep(200)
          console.log('saved ' + text)
        },
        async leave() {
          await sleep(100)
          console.log('left')
        },
      },
    },
  })
})()`

describe.each([...RUNTIMES])('a server on %s with open channels', (runtime) => {
  test('ends them when it stops, each with its leave, long before the timeout', async () => {
    const server = await serveProcess(runtime, CHANNEL, { workers: 1 })
    expect((await server.pids(1)).size).toBe(1)
    const channel = `${server.url}/_fyrqo/ch/chat`
    const sockets = await Promise.all(
      Array.from({ length: 3 }, async () => {
        const socket = new WebSocket(channel)
        const ended = new Promise<number>((resolve) => {
          socket.onclose = (e) => resolve(e.code)
        })
        await new Promise((resolve) => {
          socket.onmessage = resolve
        })
        return { socket, ended }
      }),
    )
    const streams = await Promise.all(Array.from({ length: 3 }, () => fetch(channel)))
    sockets[0]?.socket.send(JSON.stringify({ t: 'emit', e: 'save', d: 'a note' }))
    await Bun.sleep(50)
    const asked = performance.now()
    server.signalAll('SIGTERM')
    for (const { ended } of sockets) expect(await ended).toBe(1001)
    for (const stream of streams) expect(await stream.text()).toStartWith('data: {"t":"hello"')
    expect(await server.exited).toBe(0)
    expect(performance.now() - asked).toBeLessThan(3000)
    const said = server.log().match(/^(left|saved a note|onStop ran)$/gm) ?? []
    expect([...said].sort()).toEqual([
      ...Array.from({ length: 6 }, () => 'left'),
      'onStop ran',
      'saved a note',
    ])
    expect(said.at(-1)).toBe('onStop ran')
  }, 30_000)
})

/** A script of 9.8 MB. Node takes ten seconds and more for its copy at the best quality. */
const LARGE = `await (async () => {
  const { compressor } = await import(${JSON.stringify(join(import.meta.dir, '../../src/serve/compress.ts'))})
  const { compress } = compressor()
  const line = (_, i) => 'const v' + i + ' = f(' + ((i * 7919) % 104_729) + ')'
  const file = new TextEncoder().encode(Array.from({ length: 400_000 }, line).join('\\n'))
  return (request) => {
    if (new URL(request.url).pathname === '/stop') {
      void globalThis.running.stop()
      return new Response('stopping')
    }
    const headers = { 'content-type': 'text/javascript', etag: '"v1"' }
    return compress(request, new Response(file, { headers }))
  }
})()`

describe.each([...RUNTIMES])(
  'a server on %s that still makes the copy of a large file',
  (runtime) => {
    test.each(['a signal', 'its own stop()'])(
      'does not finish it first when %s ends it',
      async (how) => {
        const server = await serveProcess(runtime, LARGE, { workers: 1 })
        expect((await server.pids(1)).size).toBe(1)
        const got = await fetch(`${server.url}/_fyrqo/large.js`, {
          headers: { 'accept-encoding': 'br', connection: 'close' },
        })
        expect(got.headers.get('content-encoding')).toBe('br')
        expect((await got.arrayBuffer()).byteLength).toBeGreaterThan(9_000_000)
        const asked = performance.now()
        if (how === 'a signal') server.signalAll('SIGTERM')
        else expect(await answer(`${server.url}/stop`)).toBe('stopping')
        expect(await server.exited).toBe(0)
        expect(performance.now() - asked).toBeLessThan(5000)
      },
      60_000,
    )
  },
)
