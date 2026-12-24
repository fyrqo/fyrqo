import { describe, expect, test } from 'bun:test'
import { PROFILE_CPU_MAX_SECONDS, PROFILE_CPU_SECONDS } from '../../src/config/defaults.ts'
import { profileOf } from '../../src/serve/features.ts'
import { inspectorProfiler } from '../../src/serve/hosts/inspector.ts'
import { type CpuProfiler, cpuSeconds, profileResponse } from '../../src/serve/profile.ts'
import { createServer, type ServerInternals } from '../../src/serve/server.ts'

const app = async (): Promise<Response> => new Response('x')
const env = { FYRQO_PROFILE_TOKEN: 's3cret' }
const get = (s: ReturnType<typeof createServer>, path: string, token?: string) =>
  s.fetch(
    new Request(`http://x${path}`, token ? { headers: { authorization: `Bearer ${token}` } } : {}),
  )

/** A profiler that stops when the test says, and records what it was asked. */
function fake(): { profiler: CpuProfiler; started: number; stopped: number } {
  const state = {
    started: 0,
    stopped: 0,
    profiler: async () => {
      state.started++
      return async () => {
        state.stopped++
        return '{"nodes":[],"startTime":0,"endTime":1,"samples":[],"timeDeltas":[]}'
      }
    },
  }
  return state
}

interface CpuProfile {
  nodes: { id: number; callFrame: { functionName: string } }[]
  startTime: number
  endTime: number
  samples: number[]
  timeDeltas: number[]
}

const numbers = (v: unknown): v is number[] =>
  Array.isArray(v) && v.every((n) => typeof n === 'number')

/** Chrome DevTools' `.cpuprofile` shape (the DevTools protocol's `Profiler.Profile`). */
function isCpuProfile(v: unknown): v is CpuProfile {
  if (typeof v !== 'object' || v === null) return false
  const nodes: unknown = Reflect.get(v, 'nodes')
  return (
    Array.isArray(nodes) &&
    nodes.every(
      (n: unknown) =>
        typeof n === 'object' &&
        n !== null &&
        typeof Reflect.get(n, 'id') === 'number' &&
        typeof Reflect.get(Reflect.get(n, 'callFrame') ?? {}, 'functionName') === 'string',
    ) &&
    typeof Reflect.get(v, 'startTime') === 'number' &&
    typeof Reflect.get(v, 'endTime') === 'number' &&
    numbers(Reflect.get(v, 'samples')) &&
    numbers(Reflect.get(v, 'timeDeltas'))
  )
}

/** Keeps the CPU busy for `ms`, so the profiler has samples to take. */
function spin(ms: number): number {
  let x = 0
  const end = performance.now() + ms
  while (performance.now() < end) x += Math.sqrt(x + 1)
  return x
}

describe('cpu profiles', () => {
  test('?cpu=<seconds>: a .cpuprofile from the runtime inspector, as a download', async () => {
    const s = createServer(
      app,
      { profile: true, env },
      { host: 'bun', profiler: inspectorProfiler },
    )
    // Work while the profile runs, in slices that let the server answer: spinning once, before the profiler had
    // started, left a loaded machine's profile with no samples and its end time equal to its start.
    let done = false
    const pending = get(s, '/_fyrqo/profile?cpu=0.3', 's3cret').finally(() => {
      done = true
    })
    while (!done) {
      spin(20)
      await new Promise((r) => setTimeout(r, 0))
    }
    const res = await pending
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('content-type')).toBe('application/json')
    expect(res.headers.get('content-disposition')).toMatch(
      /^attachment; filename="fyrqo-bun-\d+\.cpuprofile"$/,
    )
    const profile: unknown = await res.json()
    if (!isCpuProfile(profile)) throw new Error(`not a .cpuprofile: ${JSON.stringify(profile)}`)
    const { nodes, samples, startTime, endTime } = profile
    expect(endTime).toBeGreaterThan(startTime)
    expect(samples.length).toBeGreaterThan(0)
    expect(nodes[0]?.callFrame.functionName).toBe('(root)')
    // Every sample names a node of the tree.
    const ids = new Set(nodes.map((n) => n.id))
    expect(samples.every((id) => ids.has(id))).toBe(true)
  })

  test('the token guards it, and without one it is served in dev only', async () => {
    const f = fake()
    const locked = createServer(app, { profile: true, env }, { host: 'node', profiler: f.profiler })
    expect((await get(locked, '/_fyrqo/profile?cpu=1')).status).toBe(404)
    expect((await get(locked, '/_fyrqo/profile?cpu=1', 'nope!!')).status).toBe(404)
    // No token in production: the readings yes, CPU profiles (the app's code paths) no.
    const open = createServer(app, { profile: true }, { host: 'node', profiler: f.profiler })
    const none = await get(open, '/_fyrqo/profile?cpu=1')
    expect([none.status, await none.text()]).toEqual([
      404,
      'CPU profiles need FYRQO_PROFILE_TOKEN outside dev.',
    ])
    // `profile` off: the app answers the path.
    const off = createServer(app, {}, { host: 'node', profiler: f.profiler })
    expect(await (await get(off, '/_fyrqo/profile?cpu=1', 's3cret')).text()).toBe('x')
    expect(f.started).toBe(0)
  })

  test('the seconds are bounded', async () => {
    const f = fake()
    const s = createServer(app, { profile: true, env }, { host: 'node', profiler: f.profiler })
    for (const bad of [
      '0',
      '-1',
      'abc',
      '1e1',
      ' 5',
      '5.',
      `${PROFILE_CPU_MAX_SECONDS + 1}`,
      'Infinity',
    ]) {
      const res = await get(s, `/_fyrqo/profile?cpu=${encodeURIComponent(bad)}`, 's3cret')
      expect([bad, res.status]).toEqual([bad, 400])
      expect(await res.text()).toContain(`at most ${PROFILE_CPU_MAX_SECONDS}`)
    }
    // Encoded, a bad value is still bad: ` 5`, `-1`, `1e1`.
    for (const bad of ['%205', '%2D1', '1%651']) {
      const res = await get(s, `/_fyrqo/profile?cpu=${bad}`, 's3cret')
      expect([bad, res.status]).toEqual([bad, 400])
    }
    expect(f.started).toBe(0)
    expect(cpuSeconds('')).toBe(PROFILE_CPU_SECONDS)
    expect(cpuSeconds('0.25')).toBe(0.25)
    expect(cpuSeconds(String(PROFILE_CPU_MAX_SECONDS))).toBe(PROFILE_CPU_MAX_SECONDS)
    expect(cpuSeconds('60.5')).toBeNull()
  })

  test('profile.cpuMaxSeconds sets the bound', async () => {
    const f = fake()
    const s = createServer(
      app,
      { profile: { cpuMaxSeconds: 2 }, env },
      { host: 'node', profiler: f.profiler },
    )
    const res = await get(s, '/_fyrqo/profile?cpu=3', 's3cret')
    expect([res.status, await res.text()]).toEqual([
      400,
      '?cpu takes the seconds to sample: more than 0 and at most 2.',
    ])
    expect(f.started).toBe(0)
    expect(cpuSeconds('2', 2)).toBe(2)
    expect(cpuSeconds('2.5', 2)).toBeNull()
    expect(cpuSeconds(String(PROFILE_CPU_MAX_SECONDS + 1), 120)).toBe(PROFILE_CPU_MAX_SECONDS + 1)
  })

  test('the seconds are read percent-decoded, as the Rust server reads them', async () => {
    const f = fake()
    const s = createServer(app, { profile: true, env }, { host: 'node', profiler: f.profiler })
    // `%35` is 5 seconds: past the bounds check (a client gone at once ends it without the wait).
    const gone = new AbortController()
    gone.abort()
    const five = await s.fetch(
      new Request('http://x/_fyrqo/profile?cpu=%35', {
        headers: { authorization: 'Bearer s3cret' },
        signal: gone.signal,
      }),
    )
    expect(five.status).toBe(200)
    // `0%2E05` is 0.05 seconds: it waits that long.
    const started = performance.now()
    expect((await get(s, '/_fyrqo/profile?cpu=0%2E05', 's3cret')).status).toBe(200)
    expect(performance.now() - started).toBeGreaterThanOrEqual(40)
    expect(f.started).toBe(2)
  })

  test('one at a time: a second profile while one runs is 409', async () => {
    const f = fake()
    const s = createServer(app, { profile: true, env }, { host: 'node', profiler: f.profiler })
    const first = get(s, '/_fyrqo/profile?cpu=0.2', 's3cret')
    // Let the first one start sampling.
    await new Promise((r) => setTimeout(r, 20))
    const second = await get(s, '/_fyrqo/profile?cpu=1', 's3cret')
    expect([second.status, await second.text()]).toEqual([
      409,
      'A CPU profile is already running; ask again when it ends.',
    ])
    expect((await first).status).toBe(200)
    expect([f.started, f.stopped]).toEqual([1, 1])
    // Once it ended, the next one runs.
    expect((await get(s, '/_fyrqo/profile?cpu=0.01', 's3cret')).status).toBe(200)
  })

  test('the dev server lifts its idle timeout for a profile', async () => {
    const lifted: string[] = []
    const url = new URL('http://x/_fyrqo/profile?cpu=0.01')
    const profile = profileOf(true, 'dev', undefined)
    if (!profile) throw new Error('profiles are on')
    const host = { runtime: 'bun', cpu: fake().profiler, untimed: () => void lifted.push('once') }
    expect((await profileResponse(new Request(url), url, profile, host)).status).toBe(200)
    expect(lifted).toEqual(['once'])
  })

  test('a client that goes away ends the profile early', async () => {
    const f = fake()
    const s = createServer(app, { profile: true, env }, { host: 'node', profiler: f.profiler })
    const abort = new AbortController()
    const started = performance.now()
    const pending = s.fetch(
      new Request('http://x/_fyrqo/profile?cpu=30', {
        headers: { authorization: 'Bearer s3cret' },
        signal: abort.signal,
      }),
    )
    await new Promise((r) => setTimeout(r, 20))
    abort.abort()
    await pending
    expect(performance.now() - started).toBeLessThan(5_000)
    expect(f.stopped).toBe(1)
  })

  test('a runtime without a profiler says so (501)', async () => {
    const internals: ServerInternals = { host: 'deno' }
    const s = createServer(app, { profile: true, env }, internals)
    const res = await get(s, '/_fyrqo/profile?cpu=1', 's3cret')
    expect([res.status, await res.text()]).toEqual([501, 'CPU profiles are not available on deno.'])
    // One whose inspector cannot start (Deno without a `node:inspector` session) gives its reason.
    const failing = createServer(
      app,
      { profile: true, env },
      {
        host: 'deno',
        profiler: async () => {
          throw new Error('inspector.Session.prototype.connect is not implemented')
        },
      },
    )
    const why = await get(failing, '/_fyrqo/profile?cpu=1', 's3cret')
    expect([why.status, await why.text()]).toEqual([
      501,
      'CPU profiles are not available on deno: inspector.Session.prototype.connect is not implemented',
    ])
    // The failed start did not hold the lock.
    const f = fake()
    const next = createServer(app, { profile: true, env }, { host: 'node', profiler: f.profiler })
    expect((await get(next, '/_fyrqo/profile?cpu=0.01', 's3cret')).status).toBe(200)
  })
})
