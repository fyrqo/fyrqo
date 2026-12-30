import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cgroupPaths, cpuAllowance } from '#config'
import { CAPACITY_TURN } from '../../src/config/defaults.ts'
import { parseArgs, withDeployArgs } from '../../src/serve/args.ts'
import { Capacity } from '../../src/serve/capacity.ts'
import { type CpuClocks, shareBeside, watchLoad } from '../../src/serve/load.ts'
import { createServer } from '../../src/serve/server.ts'
import {
  parseWorkers,
  perProcessWarning,
  restartDelay,
  workerCount,
} from '../../src/serve/workers.ts'
import { endProcesses, RUNTIMES, serveProcess, until } from './processes.ts'

afterAll(endProcesses)

describe('admission (RFC 0026)', () => {
  test('admission uses fractional CPU time even when a parent sets the only quota', () => {
    const files = new Map([
      ['/sys/fs/cgroup/team/cpu.max', '50000 100000\n'],
      ['/sys/fs/cgroup/team/api/cpu.max', 'max 100000\n'],
    ])
    const paths = cgroupPaths('2:cpu:/legacy\n0::/team/api\n')
    const available = () => cpuAllowance(4, paths, (path) => files.get(path))
    expect(available()).toBe(0.5)
    files.set('/sys/fs/cgroup/team/api/cpu.max', '25000 100000')
    expect(available()).toBe(0.25)
    files.set('/sys/fs/cgroup/team/api/cpu.max', '1000 0')
    expect(available()).toBe(0.5)
  })

  test('missing or unlimited CPU quotas preserve the host limit and paths stay in the mount', () => {
    expect(cgroupPaths(undefined)).toEqual([])
    expect(cgroupPaths('1:cpu:/legacy')).toEqual([])
    expect(cgroupPaths('0::/../host')).toEqual(['/sys/fs/cgroup'])
    const root = cgroupPaths('0::/')
    expect(cpuAllowance(1, root, () => '200000 100000')).toBe(1)
    expect(cpuAllowance(2, root, () => 'max 100000')).toBe(2)
    expect(cpuAllowance(2, root, () => undefined)).toBe(2)
  })

  test('below the limit nothing waits; at it, requests queue up to `queue`, then are refused', async () => {
    const c = new Capacity(0.1, 1)
    expect(c.admit()).toBe(true)
    expect(c.admit()).toBe(true)
    c.release()
    c.release()
    c.setLimit(1)
    expect(c.admit()).toBe(true)
    const waiting = c.admit()
    expect(waiting).toBeInstanceOf(Promise)
    expect(c.admit()).toBe(false)
    expect(c.waiting).toBe(1)
    // One finishing lets the oldest waiting one start.
    c.release()
    expect(await waiting).toBe(true)
    expect(c.running).toBe(1)
    expect(c.waiting).toBe(0)
  })

  test('the limit follows the measured share: down above the target, gone below it with nothing waiting', () => {
    const c = new Capacity(0.1, 10)
    for (let i = 0; i < 10; i++) c.admit()
    c.adjust(0.5)
    expect(c.limit).toBe(Number.POSITIVE_INFINITY)
    c.adjust(1)
    // 10 running at 100% of the CPU: 9 keep it at 90%.
    expect(c.limit).toBe(9)
    const queued = c.admit()
    expect(queued).toBeInstanceOf(Promise)
    // Below the target with a request waiting: the limit grows back, and lets it in.
    for (let i = 0; i < 2; i++) c.release()
    expect(c.running).toBe(9)
    c.adjust(0.6)
    expect(c.limit).toBeGreaterThan(9)
    expect(c.waiting).toBe(0)
    // Those that run may wait for their data: what they cost shows once they end.
    c.adjust(0.6)
    expect(c.limit).toBeLessThan(20)
    for (let i = 0; i < 5; i++) c.release()
    c.adjust(0.6)
    expect(c.limit).toBe(Number.POSITIVE_INFINITY)
  })

  test('a busy thread whose loop is late starts requests one after the other, until none waits', async () => {
    const c = new Capacity(0.1, 100)
    // One of sixteen cores: the machine has plenty.
    c.adjust(1 / 16, 1, 99)
    expect(c.admit()).toBe(true)
    c.release()
    c.adjust(1 / 16, 1, 101)
    // Pages that only compute, 6 ms each.
    const started: number[] = []
    const page = async (n: number): Promise<void> => {
      expect(await c.admit()).toBe(true)
      started.push(n)
      const end = performance.now() + 6
      while (performance.now() < end);
      c.release()
    }
    const pages = Promise.all(Array.from({ length: 6 }, (_, n) => page(n)))
    expect([started, c.waiting]).toEqual([[], 6])
    // What a timer asks for meanwhile has its turn after two of them, not after all six.
    await new Promise((turn) => setTimeout(turn, 1))
    expect(started.length).toBeLessThan(4)
    await pages
    expect(started).toEqual([0, 1, 2, 3, 4, 5])
    // Less to do, and nobody waits: as before.
    c.adjust(1 / 16, 0.5, 0)
    expect(c.admit()).toBe(true)
  })

  test('a loop that is late all the same lets half as many run', () => {
    const c = new Capacity(0.1, 100)
    for (let i = 0; i < 64; i++) c.admit()
    const limits = [1500, 1500, 750, 375, 180, 90].map((late) => {
      c.adjust(1 / 16, 1, late)
      return c.limit
    })
    expect(limits).toEqual([Number.POSITIVE_INFINITY, 32, 16, 8, 4, 4])
    // In time again, with time to spare, and most of them have ended.
    for (let i = 0; i < 40; i++) c.release()
    c.adjust(1 / 16, 0.5, 0)
    expect(c.limit).toBe(Number.POSITIVE_INFINITY)
  })

  test('a look at requests that all wait for their data proves nothing', () => {
    const c = new Capacity(0.1, 100)
    for (let i = 0; i < 60; i++) c.admit()
    c.adjust(1 / 16, 1, 1500)
    // Nobody waits, and the thread rests: all sixty still have to compute.
    c.adjust(0, 0, 0)
    expect(c.admit()).toBeInstanceOf(Promise)
    c.adjust(1 / 16, 1, 1500)
    const { limit } = c
    expect(limit).toBeLessThan(60)
    // Three looks into one wait: the limit does not go up by what an idle thread could do.
    for (let i = 0; i < 3; i++) c.adjust(0, 0, 0)
    expect(c.limit).toBeLessThan(2 * limit + 3)
  })

  test('a late loop is busy whatever part of its core it got: other programs may have the rest', () => {
    const c = new Capacity(0.1, 100)
    c.adjust(1 / 16, 0.3, 1500)
    const waits = [c.admit(), c.admit()]
    expect(waits.every((admitted) => admitted instanceof Promise)).toBe(true)
    expect(c.waiting).toBe(2)
  })

  test('one pause, such as the garbage collector’s, is over with the next measurement', () => {
    const c = new Capacity(0.1, 100)
    c.adjust(1 / 16, 0.3, 1500)
    c.adjust(1 / 16, 0.3, 0)
    expect([c.limit, c.admit()]).toEqual([Number.POSITIVE_INFINITY, true])
  })

  test('quick requests wait for a part of the time, and what runs goes on meanwhile', async () => {
    const c = new Capacity(0.5, 1000)
    c.adjust(1)
    let [ran, ticks, longest, last] = [0, 0, 0, performance.now()]
    const timer = setInterval(() => {
      longest = Math.max(longest, performance.now() - last)
      last = performance.now()
      ticks++
    }, 1)
    const cpu = process.cpuUsage()
    const from = performance.now()
    while (performance.now() - from < 400) {
      const admitted = c.admit()
      if (admitted instanceof Promise) expect(await admitted).toBe(true)
      const busy = performance.now()
      while (performance.now() - busy < 0.2);
      c.release()
      // The next request is read.
      if (++ran % 10 === 0) await Bun.sleep(0)
    }
    clearInterval(timer)
    const { user, system } = process.cpuUsage(cpu)
    // Half of the time. A machine that is busy with others makes the waits longer, and the time after.
    expect((user + system) / 1000 / (performance.now() - from)).toBeLessThan(0.75)
    // The thread never slept: its timers ran while new requests waited.
    expect(ticks).toBeGreaterThan(40)
    // Half as much to do: nobody waits any more.
    c.adjust(0.25)
    await Bun.sleep(2 * CAPACITY_TURN)
    for (let i = 0; i < 1000; i++) {
      expect(c.admit()).toBe(true)
      c.release()
    }
  })

  test('a request that runs is never stopped or counted out, whatever the load says', () => {
    const c = new Capacity(0.1, 100)
    for (let i = 0; i < 20; i++) expect(c.admit()).toBe(true)
    c.adjust(1)
    c.memory(1)
    expect([c.running, c.limit]).toEqual([20, 1])
    expect(c.admit()).toBeInstanceOf(Promise)
    for (let i = 0; i < 19; i++) c.release()
    // Its own turn comes when the last of them has ended.
    expect([c.running, c.waiting]).toEqual([1, 1])
    c.release()
    expect([c.running, c.waiting]).toEqual([1, 0])
  })

  test('one waits in the queue for `queueTime` at most', async () => {
    const c = new Capacity(0.1, 100, 1, 40)
    expect(c.admit()).toBe(true)
    const from = performance.now()
    const early = c.admit()
    await Bun.sleep(25)
    const late = c.admit()
    expect(await early).toBe(false)
    expect(performance.now() - from).toBeGreaterThanOrEqual(39)
    expect(c.waiting).toBe(1)
    c.release()
    expect(await late).toBe(true)
  })

  test('without `queue` as many may wait as have their turn in time, and with it so many', async () => {
    const sizes = async (queue?: number) => {
      const c = new Capacity(0.1, queue, undefined, 400)
      for (let i = 0; i < 100_000; i++) {
        c.admit()
        c.release()
      }
      const seen: number[] = []
      for (const pause of [0, 10, 450]) {
        await Bun.sleep(pause)
        c.adjust(0.5)
        seen.push(c.queue)
      }
      return seen
    }
    const [quick = 0, slow = 0, idle] = await sizes()
    expect(quick).toBeGreaterThan(5000)
    // One slow moment is no reason to refuse those who wait.
    expect(slow).toBeLessThan(quick)
    expect(slow).toBeGreaterThan(1024)
    expect(idle).toBe(1024)
    expect(await sizes(5)).toEqual([5, 5, 5])
  })

  test('a late server starts more in a row the quicker they are, and one that computes for long alone', async () => {
    const turns = async (each: number): Promise<number[]> => {
      const c = new Capacity(0.1, 1000)
      c.adjust(0.1, 1, 1500)
      let row = 0
      const rows: number[] = []
      const all = Array.from({ length: 40 }, async () => {
        await c.admit()
        row++
        const from = performance.now()
        while (performance.now() - from < each);
        c.release()
        setImmediate(() => {
          if (row > 0) rows.push(row)
          row = 0
        })
      })
      await Promise.all(all)
      await Bun.sleep(5)
      return rows
    }
    expect(Math.max(...(await turns(0)))).toBeGreaterThan(8)
    expect(Math.max(...(await turns(12)))).toBe(1)
  })

  test('memory: above the limit fewer run the fuller it is, and nobody waits when it has room again', async () => {
    const c = new Capacity(0.1, 100)
    for (let i = 0; i < 40; i++) c.admit()
    c.memory(0.89)
    expect([c.limit, c.holds]).toEqual([Number.POSITIVE_INFINITY, false])
    c.memory(0.925)
    expect(c.limit).toBe(30)
    c.memory(0.95)
    expect(c.limit).toBe(15)
    const waits = c.admit()
    expect(waits).toBeInstanceOf(Promise)
    // Others fill it: it is as full as before, whatever this server does.
    c.memory(0.93)
    expect(c.limit).toBe(17)
    // It goes up and down a little all the time.
    c.memory(0.94)
    expect(c.limit).toBe(19)
    // Half of the reserve is gone: no more than now.
    c.memory(0.96)
    const least = c.limit
    c.memory(0.96)
    expect(c.limit).toBe(least)
    c.memory(1)
    expect(c.limit).toBe(1)
    c.memory(0.5)
    expect(await waits).toBe(true)
    expect(c.limit).toBe(Number.POSITIVE_INFINITY)
  })

  test('what other programs use leaves less for the server, down to half of its part', () => {
    expect(shareBeside(0, 0.8, 0.9)).toBeCloseTo(0.8)
    // Others have a quarter: 65% is all that is left of the 90%.
    expect(shareBeside(0.25, 0.65, 0.9)).toBeCloseTo(0.9)
    expect(shareBeside(0.25, 0.7, 0.9)).toBeGreaterThan(0.9)
    // However much they want.
    expect(shareBeside(1, 0.45, 0.9)).toBeCloseTo(0.9)
    expect(shareBeside(1, 0.05, 0.9)).toBeLessThan(0.2)
  })

  test('who leaves the queue gives the place to another one', async () => {
    const c = new Capacity(0.1, 2)
    c.setLimit(1)
    expect(c.admit()).toBe(true)
    const leaving = new AbortController()
    const first = c.admit()
    const second = c.admit({ signal: leaving.signal })
    // Both wait, and the queue is full.
    expect([c.running, c.waiting, c.admit()]).toEqual([1, 2, false])
    leaving.abort()
    expect(await second).toBe(false)
    c.release()
    expect(await first).toBe(true)
    expect([c.running, c.waiting]).toEqual([1, 0])
  })

  test('the signal of a request is asked for only when it has waited for a turn', async () => {
    const c = new Capacity(0.1, 100)
    c.setLimit(1)
    expect(c.admit()).toBe(true)
    let asked = 0
    const visitor = () => {
      const leaving = new AbortController()
      return {
        leave: () => leaving.abort(),
        get signal() {
          asked++
          return leaving.signal
        },
      }
    }
    // Most have their turn soon.
    for (let i = 0; i < 20; i++) {
      const soon = c.admit(visitor())
      c.release()
      expect(await soon).toBe(true)
    }
    expect(asked).toBe(0)
    // One who left before anybody listened, as Deno tells it, and one who leaves later.
    const [early, late] = [visitor(), visitor()]
    const waits = [c.admit(early), c.admit(late)]
    early.leave()
    expect(await waits[0]).toBe(false)
    expect(c.waiting).toBe(1)
    late.leave()
    expect(await waits[1]).toBe(false)
    expect([c.running, c.waiting, asked]).toEqual([1, 0, 2])
  })

  test('requests that take turns are held back by the limit alone', () => {
    const c = new Capacity(0.1, 100)
    for (let i = 0; i < 10; i++) c.admit()
    c.adjust(1)
    expect(c.limit).toBe(9)
    c.release()
    c.release()
    expect(c.admit()).toBe(true)
  })

  /** Whether a server holds back quick requests after some looks, with these clocks. */
  const holds = async (clocks: Partial<CpuClocks>): Promise<boolean> => {
    let used = 0
    let looks = 0
    const all: CpuClocks = {
      // All of its core, whenever somebody asks.
      process: () => {
        looks++
        used = performance.now() * 1000
        return used
      },
      cores: 1,
      thread: () => 0,
      ...clocks,
    }
    const c = new Capacity(0.1, 10)
    const stop = watchLoad(c, all, 20)
    await until(() => looks > 4)
    stop()
    await Bun.sleep(0)
    return c.holds
  }

  test('the share is that of all workers, or its own when no answer comes', async () => {
    const beside = (sum: number | undefined) =>
      holds({ workers: { count: 4, used: async () => sum } })
    // Four workers: the others leave more than the reserve, then as good as nothing.
    expect(await beside(2.5)).toBe(false)
    expect(await beside(3.9)).toBe(true)
    expect(await beside(undefined)).toBe(true)
  })

  test('threads for long calculations in the same process are not the load of its workers', async () => {
    const beside = (apart: boolean, sum: number) =>
      holds({ threads: { apart: () => apart, used: async () => sum } })
    expect(await beside(true, 0.2)).toBe(false)
    expect(await beside(true, 0.95)).toBe(true)
    // Without such threads, all that the process uses is.
    expect(await beside(false, 0.2)).toBe(true)
  })

  test('it goes by the whole machine: a busy program beside it counts, and so does the memory', async () => {
    // Half of two processors is its own.
    const one = { cores: 2 }
    const beside = (share: number, memory?: number) => () => ({ cpu: { share, cores: 2 }, memory })
    expect(await holds({ ...one, machine: beside(0.5) })).toBe(false)
    expect(await holds({ ...one, machine: beside(1) })).toBe(true)
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(await holds({ ...one, machine: beside(0.5, 0.95) })).toBe(true)
      expect(warn.mock.calls).toEqual([
        ['[fyrqo] 95% of the memory is in use: new requests wait (server.reserve)'],
      ])
    } finally {
      warn.mockRestore()
    }
  })

  test('the server: a full queue answers 503 with Retry-After, counted; health and metrics at once', async () => {
    const capacity = new Capacity(0.1, 1)
    let open = (): void => {}
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    const s = createServer(
      async () => {
        await gate
        return new Response('done')
      },
      { health: true, metrics: true },
      { capacity },
    )
    capacity.setLimit(1)
    const first = s.fetch(new Request('http://x/a'))
    const second = s.fetch(new Request('http://x/b'))
    const third = await s.fetch(new Request('http://x/c'))
    expect(third.status).toBe(503)
    expect(third.headers.get('retry-after')).toBe('1')
    expect((await s.fetch(new Request('http://x/_fyrqo/health'))).status).toBe(200)
    open()
    expect(await (await first).text()).toBe('done')
    expect(await (await second).text()).toBe('done')
    const text = await (await s.fetch(new Request('http://x/_fyrqo/metrics'))).text()
    expect(text).toContain('fyrqo_requests_total{method="GET",route="",status="503"} 1')
    expect(text).toContain('fyrqo_requests_total{method="GET",route="",status="200"} 2')
  })

  test('retryAfter: the Retry-After of a full queue', async () => {
    const capacity = new Capacity(0.1, 0)
    let open = (): void => {}
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    const s = createServer(
      async () => {
        await gate
        return new Response('done')
      },
      { retryAfter: 7 },
      { capacity },
    )
    capacity.setLimit(1)
    const first = s.fetch(new Request('http://x/a'))
    const full = await s.fetch(new Request('http://x/b'))
    expect([full.status, full.headers.get('retry-after')]).toEqual([503, '7'])
    open()
    expect(await (await first).text()).toBe('done')
  })

  test('reserveInterval: how often the CPU is measured', async () => {
    const capacity = new Capacity(0.1, 10)
    for (let i = 0; i < 10; i++) capacity.admit()
    // Each reading: a second of CPU more, far above the target.
    let used = 0
    const cpu = (): number => {
      used += 1_000_000
      return used
    }
    const clocks = { process: cpu, cores: 1, thread: () => 0 }
    const options = { reserveInterval: 5 }
    const s = createServer(() => new Response('ok'), options, { capacity, cpu: clocks })
    // Measured every 5 ms, not every second: the limit has come down already.
    for (let i = 0; i < 100 && capacity.limit === Number.POSITIVE_INFINITY; i++) await Bun.sleep(5)
    expect(capacity.limit).toBeLessThan(10)
    s.drain()
  })

  test('the reserve is off without a CPU clock, or with reserve 0', async () => {
    const cpu = { process: () => 0, cores: 1, thread: () => 0 }
    const s = createServer(() => new Response('ok'), { reserve: 0 }, { cpu })
    expect((await s.fetch(new Request('http://x/'))).status).toBe(200)
  })
})

describe.each([...RUNTIMES])('one worker on a machine with more cores, on %s', (runtime) => {
  // Pages of 25 ms of work, forty a second: right away, or once the data is there.
  const pages = (wait: string): string => `async () => {
    ${wait}
    const end = performance.now() + 25
    while (performance.now() < end);
    return new Response('page')
  }`

  test.each([
    ['only compute', pages('')],
    ['wait for data first', pages('await sleep(20)')],
    ['wait for data for longer than a look', pages('await sleep(60)')],
  ])(
    'health checks are answered beside more pages that %s than it can serve',
    async (_, app) => {
      const server = await serveProcess(runtime, app, {
        workers: 1,
        health: true,
        reserveInterval: 100,
      })
      expect((await server.pids(1)).size).toBe(1)
      let open = true
      const statuses = new Set<number>()
      const visitors = Array.from({ length: 60 }, async () => {
        while (open) {
          const page = await fetch(`${server.url}/page`).catch(() => undefined)
          if (!page) return
          await page.text()
          statuses.add(page.status)
        }
      })
      const ask = async (): Promise<number> => {
        const start = performance.now()
        const headers = { connection: 'close' }
        const health = await fetch(`${server.url}/_fyrqo/health`, { headers })
        expect(health.status).toBe(200)
        return performance.now() - start
      }
      // All sixty one after the other would keep each health check waiting for a second and a half.
      let quick = 0
      const answered = await until(async () => {
        quick = (await ask()) < 300 ? quick + 1 : 0
        // Pages that wait leave gaps, which are no proof.
        await Bun.sleep(50)
        return quick === 10
      }, 15_000)
      open = false
      await Promise.all(visitors)
      expect([answered, [...statuses]]).toEqual([true, [200]])
    },
    40_000,
  )
})

describe('workers', () => {
  test('flags, then FYRQO_WORKERS, then the option, then auto', () => {
    expect(parseWorkers('auto')).toBe('auto')
    expect(parseWorkers('4')).toBe(4)
    expect(parseWorkers('0')).toBeUndefined()
    expect(parseWorkers('two')).toBeUndefined()
    expect(parseArgs(['--workers=3'])).toEqual({ workers: 3 })
    expect(() => parseArgs(['--workers', 'x'])).toThrow('--workers must be auto')
    const saved = process.env.FYRQO_WORKERS
    try {
      delete process.env.FYRQO_WORKERS
      expect(withDeployArgs({}).workers).toBe('auto')
      expect(withDeployArgs({ workers: 2 }).workers).toBe(2)
      process.env.FYRQO_WORKERS = '5'
      expect(withDeployArgs({ workers: 2 }).workers).toBe(5)
      expect(withDeployArgs({ workers: 2 }, ['--workers', '1']).workers).toBe(1)
      process.env.FYRQO_WORKERS = 'lots'
      expect(withDeployArgs({ workers: 2 }).workers).toBe(2)
    } finally {
      if (saved === undefined) delete process.env.FYRQO_WORKERS
      else process.env.FYRQO_WORKERS = saved
    }
  })

  test('the count: every core for auto; one, with the reason, where a port is not shared; never a refusal', () => {
    const linux = { cores: 8, noSharedPort: null }
    const mac = { cores: 8, noSharedPort: 'Bun on darwin gives every connection to one process' }
    expect(workerCount('auto', 3000, linux)).toEqual({ count: 8 })
    expect(workerCount('auto', 3000, linux, ['channels', 'sse'])).toMatchObject({ count: 1 })
    expect(workerCount(3, 3000, linux, ['channels', 'sse'])).toEqual({ count: 3 })
    expect(workerCount(3, 3000, linux)).toEqual({ count: 3 })
    expect(workerCount('auto', 3000, mac)).toEqual({ count: 1 })
    const refused = workerCount(4, 3000, mac)
    expect(refused.count).toBe(1)
    expect(refused.note).toContain('Bun on darwin')
    // What a flag of the start command changes is said for `auto` too, but not where one core is all there is.
    const flag = { cores: 8, noSharedPort: 'it takes a flag', fix: 'Start it with the flag.' }
    expect(workerCount('auto', 3000, flag)).toMatchObject({ count: 1 })
    expect(workerCount('auto', 3000, flag).note).toEndWith('running 1. Start it with the flag.')
    expect(workerCount('auto', 3000, { ...flag, cores: 1 })).toEqual({ count: 1 })
    expect(workerCount('auto', 0, linux)).toEqual({ count: 1 })
    expect(workerCount(2, 0, linux).note).toContain('fixed port')
  })

  test('restartDelay: how long a worker that died waits to start again', () => {
    expect(restartDelay({})).toBe(1000)
    expect(restartDelay({ restartDelay: 0 })).toBe(0)
    expect(restartDelay({ restartDelay: 250 })).toBe(250)
  })

  test('state kept per process is said once, with how to share it', () => {
    expect(perProcessWarning(1, ['kv'])).toBeUndefined()
    expect(perProcessWarning(4, [])).toBeUndefined()
    const w = perProcessWarning(4, ['kv', 'rateLimit', 'channels'])
    expect(w).toContain('4 workers')
    expect(w).toContain("driver: 'sqlite'")
    expect(w).toContain('server.workers: 1')
    // Channels share through the app's broker.
    expect(w).toContain('drivers.pubsub')
  })
})

const work = mkdtempSync(join(tmpdir(), 'fyrqo-workers-'))
afterAll(() => rmSync(work, { recursive: true, force: true }))
const src = join(import.meta.dir, '..', '..', 'src', 'serve', 'hosts')

/** Starts `script` with `runtime`, two workers on a free port, and returns the pids that answered. */
async function pidsOf(
  runtime: string,
  host: 'bun' | 'node',
  restart = false,
): Promise<Set<string>> {
  // A port the OS gives: one picked at random can be held by an outgoing connection.
  const probe = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
  const port = probe.port
  probe.stop(true)
  const script = join(work, `${host}.ts`)
  const call =
    host === 'bun'
      ? `import { serveBun } from ${JSON.stringify(join(src, 'bun.ts'))}\nawait serveBun(app, opts)`
      : `import { serveNode } from ${JSON.stringify(join(src, 'node.ts'))}\nawait serveNode(app, opts)`
  writeFileSync(
    script,
    `const app = () => new Response(String(process.pid))
const opts = { port: ${port}, host: '127.0.0.1', workers: 2, perProcess: ['kv'] }
${call}
`,
  )
  // Node runs it bundled, as the node adapter ships it.
  let entry = script
  if (host === 'node') {
    const built = await Bun.build({
      entrypoints: [script],
      outdir: work,
      target: 'node',
      naming: 'node.mjs',
    })
    expect(built.success).toBe(true)
    entry = join(work, 'node.mjs')
  }
  const proc = Bun.spawn([runtime, entry], {
    env: { ...process.env, FYRQO_WORKERS: '' },
    stdout: 'ignore',
    stderr: 'pipe',
  })
  try {
    const pids = new Set<string>()
    // By time: a busy machine starts the second process long after the first one has answered hundreds of requests.
    const until = performance.now() + 10_000
    while (performance.now() < until && pids.size < 2) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/`, { headers: { connection: 'close' } })
        pids.add(await r.text())
      } catch {
        await Bun.sleep(50)
      }
    }
    expect(pids.has(String(proc.pid))).toBe(false)
    if (restart) {
      // A worker that dies is replaced: a new process answers.
      const [dead] = [...pids]
      process.kill(Number(dead), 'SIGKILL')
      const before = new Set(pids)
      const again = performance.now() + 10_000
      while (performance.now() < again && pids.size === before.size) {
        try {
          const r = await fetch(`http://127.0.0.1:${port}/`, { headers: { connection: 'close' } })
          pids.add(await r.text())
        } catch {}
        await Bun.sleep(25)
      }
      expect(pids.size).toBe(3)
    }
    return pids
  } finally {
    proc.kill('SIGTERM')
    expect(await proc.exited).toBe(0)
    const err = await new Response(proc.stderr).text()
    expect(err).toContain('memory store')
  }
}

describe.if(process.platform === 'linux')('worker processes share the port', () => {
  test('Bun: two processes answer, the supervisor serves none, restarts one that dies, SIGTERM stops all', async () => {
    expect((await pidsOf('bun', 'bun', true)).size).toBe(3)
  }, 30_000)
  test.if(Bun.which('node') !== null)(
    'Node: node:cluster',
    async () => {
      const node = Bun.which('node') ?? 'node'
      expect((await pidsOf(node, 'node')).size).toBe(2)
    },
    30_000,
  )
})
