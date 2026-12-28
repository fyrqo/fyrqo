import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cgroupPaths, cpuAllowance } from '#config'
import { CAPACITY_SLEEP } from '../../src/config/defaults.ts'
import { parseArgs, withDeployArgs } from '../../src/serve/args.ts'
import { Capacity, type CpuClocks, watchCpu } from '../../src/serve/capacity.ts'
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
    // In time again, with time to spare.
    c.adjust(1 / 16, 0.5, 0)
    expect(c.limit).toBe(Number.POSITIVE_INFINITY)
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

  test('quick requests, over the target one at a time: the server rests as long as the share asks for', async () => {
    const c = new Capacity(0.1, 100)
    expect(c.admit()).toBe(true)
    c.release()
    // All of its time at a target of 90%: a rest comes first, and who waited runs after it, in turn.
    c.adjust(1)
    const [first, second] = [c.admit(), c.admit()]
    expect([first, second].every((admitted) => admitted instanceof Promise)).toBe(true)
    expect(await first).toBe(true)
    c.release()
    expect(await second).toBe(true)
    c.release()
    // The next rest comes after nine milliseconds of work: until then nobody waits.
    expect(c.admit()).toBe(true)
    c.release()
    // Half as much to do: it rests no more.
    c.adjust(0.45)
    await Bun.sleep(20)
    expect(c.admit()).toBe(true)
  })

  test('the part of the time in which requests start follows the share, and keeps to the target', async () => {
    const c = new Capacity(0.5, 100)
    c.adjust(1)
    let [rested, waits] = [0, 0]
    const from = performance.now()
    while (performance.now() - from < 200) {
      const admitted = c.admit()
      if (admitted !== true) {
        const t = performance.now()
        expect(await admitted).toBe(true)
        rested += performance.now() - t
        waits++
      }
      c.release()
    }
    // Half of the time, in many short rests. A machine that is busy with others makes them longer, and the time after.
    expect(waits).toBeGreaterThan(3)
    expect(rested / (performance.now() - from)).toBeGreaterThan(0.3)
    expect(rested / (performance.now() - from)).toBeLessThan(0.7)
  })

  test('a rest refuses nobody: without a place in the queue a request runs at once', () => {
    const c = new Capacity(0.1, 1)
    c.adjust(1)
    expect(c.admit()).toBeInstanceOf(Promise)
    expect(c.admit()).toBe(true)
    // The limit still refuses.
    c.setLimit(1)
    expect(c.admit()).toBe(false)
  })

  test('who leaves in a rest and has no turn at its end gives the place to another one', async () => {
    const c = new Capacity(0.1, 2)
    c.setLimit(1)
    c.adjust(1)
    const leaving = new AbortController()
    const first = c.admit()
    const second = c.admit({ signal: leaving.signal })
    // It rests: both wait, and the queue is full.
    expect([c.running, c.waiting]).toEqual([0, 2])
    leaving.abort()
    expect(await first).toBe(true)
    expect(await second).toBe(false)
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

  test('few rests of some milliseconds, not many short ones', async () => {
    const c = new Capacity(0.1, 1000)
    c.adjust(1)
    await c.admit()
    c.release()
    let rests = 0
    const from = performance.now()
    while (performance.now() - from < 300) {
      const turn = c.admit()
      if (turn !== true) rests++
      await turn
      c.release()
      await Bun.sleep(0)
    }
    // A tenth of the time, five milliseconds each: one in 50 ms.
    expect(rests).toBeGreaterThan(0)
    expect(rests).toBeLessThanOrEqual(7)
  })

  test('where the host can sleep, the rests are short, nobody waits for their end, and the share is kept', () => {
    const slept: number[] = []
    // A system that wakes the thread later than it was asked to.
    const c = new Capacity(0.2, 0, undefined, (ms) => {
      const until = performance.now() + ms + 0.5
      while (performance.now() < until);
      slept.push(ms + 0.5)
    })
    expect(c.admit()).toBe(true)
    c.release()
    expect(slept).toEqual([])
    c.adjust(1)
    const from = performance.now()
    while (performance.now() - from < 300) {
      expect(c.admit()).toBe(true)
      c.release()
    }
    const part = slept.reduce((all, ms) => all + ms, 0) / (performance.now() - from)
    expect(Math.max(...slept)).toBeLessThanOrEqual(2 * CAPACITY_SLEEP + 0.5)
    expect(part).toBeGreaterThan(0.15)
    expect(part).toBeLessThan(0.25)
    // Its share is small enough again.
    c.adjust(0.5)
    slept.length = 0
    c.admit()
    expect(slept).toEqual([])
  })

  test('requests that take turns are held back by the limit, without rests', () => {
    const c = new Capacity(0.1, 100)
    for (let i = 0; i < 10; i++) c.admit()
    c.adjust(1)
    expect(c.limit).toBe(9)
    c.release()
    c.release()
    expect(c.admit()).toBe(true)
  })

  test('the share is that of all workers, or its own when no answer comes', async () => {
    /** What a worker that uses all of its cores does when the others say `sum`. */
    const rests = async (sum: number | undefined): Promise<boolean> => {
      let used = 0
      const cpu = (): number => {
        used += 1_000_000
        return used
      }
      const c = new Capacity(0.1, 10)
      const told: number[] = []
      const workers: CpuClocks['workers'] = {
        count: 4,
        used: async (share) => {
          told.push(share)
          return sum
        },
      }
      const stop = watchCpu(c, { process: cpu, cores: 1, thread: () => 0, workers }, 5)
      await until(() => told.length > 0)
      stop()
      await Bun.sleep(0)
      expect(told[0]).toBeGreaterThan(1)
      return c.admit() !== true
    }
    // Four workers: the others leave more than the reserve, then as good as nothing.
    expect(await rests(2.5)).toBe(false)
    expect(await rests(3.9)).toBe(true)
    expect(await rests(undefined)).toBe(true)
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
