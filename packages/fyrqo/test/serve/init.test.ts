/** An `init` that fails is tried again until it works, on real processes: alone, and as one of several workers. */
import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { endProcesses, RUNTIMES, type ServerProcess, serveProcess, until } from './processes.ts'

afterAll(endProcesses)

/** An app whose `init` throws until `works` is true. */
const app = (works: string): string => `Object.assign(async () => new Response('ok'), {
  async init() {
    const { existsSync, mkdirSync } = await import('node:fs')
    if (!(${works})) throw new Error('no database')
  },
})`

const status = (url: string): Promise<number> =>
  fetch(url, { headers: { connection: 'close' } }).then(
    (r) => r.status,
    () => 0,
  )
const count = (server: ServerProcess, text: string): number => server.log().split(text).length - 1

describe.each([...RUNTIMES])('init on %s', (runtime) => {
  /** The folder the servers run in: the files that their `init` looks for. */
  const cwd = mkdtempSync(join(tmpdir(), 'fyrqo-init-'))
  afterAll(() => rmSync(cwd, { recursive: true, force: true }))

  test.if(process.platform === 'linux')(
    'one of three workers fails: soon every visitor gets an answer',
    async () => {
      // The first process to make the folder is the one that fails, once.
      const first = "(() => { try { mkdirSync('one'); return false } catch { return true } })()"
      const options = { workers: 3, health: true }
      const server = await serveProcess(runtime, app(first), options, { cwd })
      expect(await until(() => count(server, 'init failed') === 1)).toBe(true)
      expect((await server.pids(3)).size).toBe(3)
      const visits = await Promise.all(Array.from({ length: 60 }, () => status(`${server.url}/`)))
      expect(visits.filter((s) => s !== 200)).toEqual([])
      const ready = await Promise.all(
        Array.from({ length: 30 }, () => status(`${server.url}/_fyrqo/ready`)),
      )
      expect(ready.filter((s) => s !== 200)).toEqual([])
      expect(count(server, 'init failed')).toBe(1)
      server.signalAll('SIGTERM')
      expect(await server.exited).toBe(0)
    },
    30_000,
  )

  test('alone: 503 while it fails, one line for each try, and ready once it works', async () => {
    const options = { workers: 1, health: true, restartDelay: 100 }
    const server = await serveProcess(runtime, app("existsSync('two')"), options, { cwd })
    const tries = (): string[] => server.log().match(/trying again in [\d.]+ s/g) ?? []
    expect(await until(() => tries().length >= 3)).toBe(true)
    // The pause doubles.
    expect(tries().slice(0, 3)).toEqual(['0.1', '0.2', '0.4'].map((s) => `trying again in ${s} s`))
    expect(server.log()).toContain('no database')
    expect(await status(`${server.url}/_fyrqo/ready`)).toBe(503)
    expect(await status(`${server.url}/_fyrqo/health`)).toBe(200)
    const refused = await fetch(server.url)
    expect([refused.status, refused.headers.get('retry-after')]).toEqual([503, '5'])
    // A browser that keeps its connection would come back to this one of several workers.
    expect(refused.headers.get('connection')).toBe('close')
    await Bun.write(join(cwd, 'two'), '')
    expect(await until(async () => (await status(`${server.url}/_fyrqo/ready`)) === 200)).toBe(true)
    expect(await status(server.url)).toBe(200)
    server.signalAll('SIGTERM')
    expect(await server.exited).toBe(0)
  }, 30_000)

  test('`--jobs only`: the process waits for the next try, then runs its jobs', async () => {
    const jobs = `Object.assign(${app("existsSync('three')")}, {
      jobs: {
        driver: 'memory',
        queueOnly() {},
        start() {
          console.log('jobs run')
          const timer = setInterval(() => {}, 1000)
          return { stop: async () => clearInterval(timer) }
        },
      },
    })`
    const options = { jobs: 'only', restartDelay: 300 }
    const server = await serveProcess(runtime, jobs, options, { cwd })
    expect(await until(() => count(server, 'init failed') === 2)).toBe(true)
    expect(server.log()).not.toContain('jobs run')
    await Bun.write(join(cwd, 'three'), '')
    expect(await until(() => server.log().includes('jobs run'))).toBe(true)
    server.signalAll('SIGTERM')
    expect(await server.exited).toBe(0)
  }, 30_000)

  test('it stops while it waits for the next try', async () => {
    const options = { workers: 1, restartDelay: 60_000 }
    const server = await serveProcess(runtime, app('false'), options)
    expect(await until(async () => (await status(server.url)) === 503)).toBe(true)
    const asked = performance.now()
    server.signalAll('SIGTERM')
    expect(await server.exited).toBe(0)
    expect(performance.now() - asked).toBeLessThan(5000)
  }, 30_000)
})
