/** No number of Fyrqo's or of a runtime holds a server back where the machine could do more: on real servers of each. */
import { afterAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { endProcesses, RUNTIMES, serveProcess, until } from './processes.ts'

afterAll(endProcesses)

describe.each(RUNTIMES)('%s', (runtime) => {
  test('a worker calls another server for 600 visitors at once', async () => {
    let now = 0
    let most = 0
    const { promise: together, resolve: all } = Promise.withResolvers<void>()
    const late = setTimeout(all, 10_000)
    const backend = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch() {
        most = Math.max(most, ++now)
        // Each answer waits until all calls are here.
        if (now === 600) all()
        await together
        return new Response('ok')
      },
    })
    try {
      // One worker gets them all in the worst case: Bun lets 256 calls of a process run at once by itself.
      const server = await serveProcess(
        runtime,
        `async (request) => new URL(request.url).pathname === '/up'
          ? new Response('up')
          : new Response(await (await fetch('${backend.url}')).text())`,
        { workers: 2, reserve: 0 },
      )
      const up = (): Promise<boolean> =>
        fetch(`${server.url}/up`).then(
          (r) => r.ok,
          () => false,
        )
      expect(await until(up, 10_000)).toBe(true)
      // This process has Bun's limit too, so others ask.
      const ask = `const all = await Promise.all(Array.from({ length: 300 }, () => fetch('${server.url}/').then((r) => r.text())))
process.stdout.write(String(all.filter((text) => text === 'ok').length))`
      const asking = [1, 2].map(() =>
        Bun.spawn([process.execPath, '-e', ask], {
          env: { ...process.env, BUN_CONFIG_MAX_HTTP_REQUESTS: '1000' },
          stdout: 'pipe',
        }),
      )
      const told = await Promise.all(asking.map((child) => new Response(child.stdout).text()))
      expect([told, most]).toEqual([['300', '300'], 600])
      server.signalAll('SIGTERM')
    } finally {
      clearTimeout(late)
      await backend.stop(true)
    }
  }, 40_000)
})

// Bun has 512 of its own, and no option for it.
describe.each(RUNTIMES.filter((name) => name !== 'bun'))('%s', (runtime) => {
  test.skipIf(process.platform !== 'linux' || !Bun.which('ss'))(
    'as many new connections wait as the system allows',
    async () => {
      const server = await serveProcess(runtime, `() => new Response('up')`, { workers: 1 })
      const up = (): Promise<boolean> =>
        fetch(server.url).then(
          (r) => r.ok,
          () => false,
        )
      expect(await until(up, 10_000)).toBe(true)
      const { port } = new URL(server.url)
      const [, line = ''] = Bun.spawnSync(['ss', '-ltn', `sport = :${port}`])
        .stdout.toString()
        .split('\n')
      expect(Number(line.split(/\s+/)[2])).toBe(
        Number(readFileSync('/proc/sys/net/core/somaxconn', 'utf8')),
      )
      server.signalAll('SIGTERM')
    },
    30_000,
  )
})
