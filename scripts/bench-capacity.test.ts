import { expect, test } from 'bun:test'
import {
  assess,
  capacityCases,
  capacitySettings,
  processReading,
  surgeConnections,
  windowOf,
} from './bench-capacity.ts'

test('the HTTP-only capacity fixture leaves production worker affinity intact', () => {
  const options = { perProcess: ['channels', 'sse', 'cache'] }
  expect(capacitySettings(options).perProcess).toEqual(['channels', 'cache'])
  expect(options.perProcess).toContain('sse')
  expect(capacitySettings({}).perProcess).toBeUndefined()
})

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
    'normal 503': 0,
    'load 503': 400,
    'load CPU %': 85,
    'load RSS growth MiB': 10,
  })
  expect(check({ ...normal, busy: 9 })['normal 503']).toBe(9)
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

test('a long run reuses connections but gives new workers a chance to accept traffic', async () => {
  const sockets = new Set<number>()
  const closed: number[] = []
  let requests = 0
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req, host) {
      const peer = host.requestIP(req)
      if (peer) sockets.add(peer.port)
      requests++
      if (req.headers.get('connection') === 'close') closed.push(requests)
      // End the window at a fixed request count, independent of machine speed.
      return new Response('ok', { status: requests === 201 ? 409 : 200 })
    },
  })
  try {
    await expect(windowOf(server.url.href, 1, 5000)).rejects.toThrow('409')
    expect(closed).toEqual([100, 200])
    expect(sockets.size).toBeGreaterThanOrEqual(3)
  } finally {
    server.stop(true)
  }
})

test('the client must be able to issue the specified load', () => {
  expect(surgeConnections(12, undefined)).toBe(144)
  expect(surgeConnections(12, '144')).toBe(144)
  expect(surgeConnections(1, '64')).toBe(64)
  expect(surgeConnections(128, undefined)).toBe(256)
  expect(() => surgeConnections(12, '2')).toThrow('BUN_CONFIG_MAX_HTTP_REQUESTS')
})

test('each capacity row starts a fresh host after the previous surge', async () => {
  const server = {
    name: 'test',
    start: (port: number) =>
      Bun.spawn([
        process.execPath,
        '-e',
        `Bun.serve({hostname:'127.0.0.1',port:${port},fetch:()=>new Response(String(process.pid))})`,
      ]),
  }
  const pids = new Set<number>()
  const rows: string[] = []
  for await (const { key, pid, url } of capacityCases([server], '.')) {
    expect(await (await fetch(url)).text()).toBe(String(pid))
    pids.add(pid)
    rows.push(key)
  }
  expect(rows).toEqual([
    'test 1 static',
    'test 1 html',
    'test 1 json',
    'test auto static',
    'test auto html',
    'test auto json',
  ])
  expect(pids.size).toBe(rows.length)
})
