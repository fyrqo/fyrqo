/**
 * Many visitors at once, on both servers, one process (on Rust: one thread) and several: 200 visitors, 50 at a time,
 * each with a cookie, a session, a language and a theme of its own. Each asks at once for a page with a guard, a
 * loader, stores and a late part, for a page all share one copy of, for an endpoint and for a live stream. No answer
 * may hold anything of another visitor. One in four leaves in the middle. Then the server answers at once, has
 * nothing open for them any more, and its memory is back where it was.
 *
 * `fixtures/visitors` is built once for each server. The last tests show that the checks can fail: its `/api/mixed`
 * keeps what visitors send in a variable of the module. Linux: the open connections come from `/proc`.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { cpSync, readFileSync, rmSync } from 'node:fs'
import { Agent } from 'node:http'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { HEALTH_PATH, METRICS_PATH, PROFILE_PATH } from '../packages/fyrqo/src/config/defaults.ts'
import { startLocal } from '../scripts/local-server.ts'
import { ask, crowd, type Door, PAGE, VISITORS, visitor } from './crowd.ts'

/**
 * Half of what a server keeps that has a page of each visitor of one crowd: 2 MB. The heap of a JavaScript process
 * swings by up to 1 MB with the code it compiles and drops.
 */
const MAX_GROWTH = (VISITORS * PAGE) / 2
/** The most a server may take to let go of everything. It is asked until then, not waited for. */
const PATIENCE = 10_000
const TOKEN = 'many-visitors'

const repository = join(import.meta.dir, '..')
// Inside the repository, so the app resolves `fyrqo` as the fixture does.
const builds = join(repository, '.fyrqo', 'many-visitors')
const RUNTIMES = ['ts', 'rust'] as const
type Runtime = (typeof RUNTIMES)[number]

beforeAll(async () => {
  rmSync(builds, { recursive: true, force: true })
  const cli = join(repository, 'packages', 'fyrqo', 'bin', 'fyrqo.ts')
  for (const runtime of RUNTIMES) {
    const cwd = join(builds, runtime)
    cpSync(join(import.meta.dir, 'fixtures', 'visitors'), cwd, { recursive: true })
    const command = ['bun', cli, 'build', '--runtime', runtime]
    const build = Bun.spawn(command, { cwd, stdout: 'ignore', stderr: 'inherit' })
    if ((await build.exited) !== 0) throw new Error(`the build for ${runtime} failed`)
  }
}, 900_000)
afterAll(() => rmSync(builds, { recursive: true, force: true }))

/** Starts a server, and stops it when `use` is done with its port. */
async function serving(
  runtime: Runtime,
  workers: number,
  use: (port: number) => Promise<void>,
): Promise<void> {
  const dist = join(builds, runtime, 'dist')
  const command = runtime === 'ts' ? ['bun', join(dist, 'index.js')] : [join(dist, 'server', 'app')]
  const env = {
    ...process.env,
    FYRQO_DIST: dist,
    FYRQO_PROFILE_TOKEN: TOKEN,
    SESSION_SECRET: 'many-visitors-session-key-0123456789',
  }
  const { proc, port } = await startLocal(
    `the ${runtime} server`,
    (free) => {
      const flags = ['--host', '127.0.0.1', '--port', String(free), '--workers', String(workers)]
      return Bun.spawn([...command, ...flags], { env, stdout: 'ignore', stderr: 'inherit' })
    },
    HEALTH_PATH,
  )
  try {
    await use(port)
  } finally {
    proc.kill()
    await proc.exited
  }
}

/** The connections to `port` that a process still holds. */
function connections(port: number): number {
  const local = `:${port.toString(16).toUpperCase().padStart(4, '0')}`
  const lines = readFileSync('/proc/net/tcp', 'utf8').split('\n').slice(1)
  return lines.filter((line) => {
    const [, address = '', , state, , , , , , inode] = line.trim().split(/\s+/)
    // State 0A listens. Without an inode, only the kernel still knows the connection.
    return address.endsWith(local) && state !== '0A' && inode !== '0'
  }).length
}

/** What a server has open for its visitors: connections, requests it still runs, live streams the app counts. */
interface Open {
  connections: number
  requests: number
  streams: number
}
const NOTHING: Open = { connections: 0, requests: 0, streams: 0 }

async function open(port: number, workers: number): Promise<Open> {
  const now: Open = { ...NOTHING, connections: connections(port) }
  const door: Door = { port, agent: false }
  // One after the other, each on a connection of its own: of several processes, any may be the one that answers.
  for (let i = 0; i < (workers > 1 ? 30 : 1); i++) {
    const metrics = await ask(door, METRICS_PATH)
    // The question itself is a request, too.
    const requests = Number(/^fyrqo_requests_in_flight (\d+)$/m.exec(metrics.text)?.[1]) - 1
    const streams = Number(/\d+/.exec((await ask(door, '/api/open')).text)?.[0])
    now.requests = Math.max(now.requests, requests)
    now.streams = Math.max(now.streams, streams)
  }
  return now
}

/**
 * The memory in use, in bytes: the lowest of five readings, as JavaScript frees some things a collection later. Of
 * several processes, the smallest one.
 */
async function memory(port: number, runtime: Runtime): Promise<number> {
  const headers = { authorization: `Bearer ${TOKEN}` }
  const readings: number[] = []
  while (readings.length < 5) {
    // Both requests over one connection, so the same process answers them.
    const agent = new Agent({ keepAlive: true, maxSockets: 1 })
    // A snapshot of the JavaScript heap starts with a collection.
    if (runtime === 'ts') await ask({ port, agent }, `${PROFILE_PATH}?heap`, { headers })
    const { text } = await ask({ port, agent }, PROFILE_PATH, { headers })
    readings.push(Number(/"heapUsed":(\d+)/.exec(text)?.[1]))
    agent.destroy()
  }
  return Math.min(...readings)
}

/** Asks until the answer is good, for as long as a server may take. The last answer. */
async function until<T>(question: () => Promise<T>, good: (answer: T) => boolean): Promise<T> {
  const end = performance.now() + PATIENCE
  for (;;) {
    const answer = await question()
    if (good(answer) || performance.now() > end) return answer
  }
}

/** What is open once it is as expected, or when a server took too long to get there. */
const opened = (port: number, workers: number, expected: Open): Promise<Open> =>
  until(
    () => open(port, workers),
    (now) => isDeepStrictEqual(now, expected),
  )

test.each([
  ['ts', 1],
  ['ts', 3],
  ['rust', 1],
  ['rust', 3],
] as const)(
  'nobody gets or leaves anything: %s, workers: %d',
  async (runtime, workers) => {
    await serving(runtime, workers, async (port) => {
      // The first crowds, one for each process, compile the code and fill the caches.
      for (let i = 0; i < workers; i++) expect(await crowd(port)).toEqual([])
      expect(await opened(port, workers, NOTHING)).toEqual(NOTHING)
      const most = (await memory(port, runtime)) + MAX_GROWTH

      // Whatever is kept of a visit adds up, so a little of each is enough to be found.
      for (let i = 0; i < 8; i++) expect(await crowd(port)).toEqual([])
      const asked = performance.now()
      expect((await ask({ port, agent: false }, HEALTH_PATH)).status).toBe(200)
      expect(performance.now() - asked).toBeLessThan(1000)
      expect(await opened(port, workers, NOTHING)).toEqual(NOTHING)
      const now = await until(
        () => memory(port, runtime),
        (used) => used < most,
      )
      expect(now).toBeLessThan(most)
    })
  },
  60_000,
)

test.each(RUNTIMES)(
  'a server that mixes visitors up and keeps them is found: %s',
  async (runtime) => {
    await serving(runtime, 1, async (port) => {
      // Somebody who is still there.
      const agent = new Agent()
      const guest = visitor({ port, agent }, 0)
      expect(await guest.enter()).toEqual([])
      const stream = guest.listen('more than it ever says').catch(() => 'left')
      const one: Open = { connections: 1, requests: 0, streams: 1 }
      expect(await opened(port, 1, one)).toEqual(one)
      agent.destroy()
      expect(await stream).toBe('left')
      expect(await opened(port, 1, NOTHING)).toEqual(NOTHING)

      expect(await crowd(port)).toEqual([])
      const most = (await memory(port, runtime)) + MAX_GROWTH
      const found = await crowd(port, true)
      const mixed = /^\/api\/mixed for guest\d+ holds guest\d+$/
      expect(found.filter((line) => mixed.test(line)).length).toBeGreaterThan(VISITORS / 2)
      expect(found.filter((line) => !mixed.test(line))).toEqual([])
      expect(await memory(port, runtime)).toBeGreaterThan(most)
    })
  },
  60_000,
)
