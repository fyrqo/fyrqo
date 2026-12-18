import { expect, test } from 'bun:test'
import { assess, processReading, windowOf } from './bench-capacity.ts'

test('CPU time excludes the command and RSS is in MiB', () => {
  const stat = '901 (a ) name) S 2 3 4 5 6 7 8 9 10 11 100 50 13'
  expect(processReading(stat, 'Name:\tbun\nVmRSS:\t 10240 kB\n')).toEqual({
    ticks: 150,
    mb: 10,
    processes: 1,
  })
  expect(() => processReading(stat, '')).toThrow()
})

test('capacity validates the reserve, p99, RSS and worker set independently of baseline', () => {
  const normal = { ok: 80, busy: 0, p99: 2, elapsed: 1000 }
  const stress = { ok: 100, busy: 400, p99: 25, elapsed: 1000 }
  const a = { ticks: 1, mb: 250, processes: 2 }
  const b = { ticks: 171, mb: 260, processes: 2 }
  const check = (start = normal, load = stress, after = b) => assess(start, load, a, after, 100, 2)
  expect(check()).toMatchObject({
    'load ms per request': 10,
    'load CPU %': 85,
    'load RSS growth MiB': 10,
  })
  expect(() => check(normal, { ...stress, ok: 0 })).toThrow('successful')
  expect(() => check(normal, { ...stress, p99: 1001 })).toThrow('p99')
  expect(() => check(normal, stress, { ...b, mb: 400 })).toThrow('RSS')
  expect(() => check(normal, stress, { ...b, ticks: 200 })).toThrow('CPU')
  expect(() => check(normal, stress, { ...b, processes: 1 })).toThrow('Worker count')
})

test('only 503s with a numeric Retry-After count as overload, failed requests make the run fail', async () => {
  let status = 503
  let retry = true
  const s = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Response('body', { status, headers: retry ? { 'retry-after': '1' } : {} }),
  })
  try {
    const url = s.url.href
    const busy = await windowOf(url, 1, 5)
    expect(busy.busy).toBeGreaterThan(0)
    expect(busy.ok).toBe(0)
    retry = false
    await expect(windowOf(url, 1, 5)).rejects.toThrow('503')
    status = 404
    await expect(windowOf(url, 1, 5)).rejects.toThrow('404')
    status = 200
    expect((await windowOf(url, 1, 5)).ok).toBeGreaterThan(0)
  } finally {
    s.stop(true)
  }
})
