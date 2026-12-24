/** The background jobs in the metrics (RFC 0045): the same lines as `crates/fyrqo-server/tests/job_metrics.rs`. */
import { afterAll, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sqlite } from '#data'
import { databaseQueue, type JobQueue, jobsHost, memoryQueue } from '#jobs'
import { job } from '../../src/jobs/job.ts'
import { workerLine, workerRelay } from '../../src/serve/relay.ts'
import { createServer, type ServerInternals } from '../../src/serve/server.ts'
import type { ServeOptions } from '../../src/serve/types.ts'
import { createHandler } from '../../src/server/handler.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-job-metrics-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const modules = {
  mail: job({ run() {} }),
  report: job({
    retry: { attempts: 2, backoff: 'fixed', minDelay: 1 },
    run() {
      throw new Error('down')
    },
  }),
}

function serverOf(queue: JobQueue, options: ServeOptions = {}, internals: ServerInternals = {}) {
  const app = createHandler({
    manifest: { islands: {}, loader: '' },
    routes: [
      {
        id: '/send',
        pattern: '/send',
        layouts: [],
        endpoint: {
          async POST(ctx) {
            const [name = 'mail', delay = '0'] = (await ctx.request.text()).split(' ')
            await ctx.jobs.send(name, undefined, { delay: Number(delay) })
            return new Response('sent')
          },
        },
      },
    ],
    hooks: { drivers: { queue: () => queue } },
    options: { jobs: { poll: 5 } },
    jobs: { modules, host: jobsHost },
  })
  return createServer(app, { metrics: true, ...options }, internals)
}
type Server = ReturnType<typeof serverOf>

const send = async (server: Server, what: string) =>
  (await server.fetch(new Request('http://x/send', { method: 'POST', body: what }))).text()
const jobLines = async (server: Server) =>
  (await (await server.fetch(new Request('http://x/_fyrqo/metrics'))).text())
    .split('\n')
    .filter((line) => line.startsWith('fyrqo_job'))
/** The lines, once `line` is one of them. */
async function until(server: Server, line: string): Promise<string[]> {
  for (let i = 0; i < 400; i++) {
    const lines = await jobLines(server)
    if (lines.includes(line)) return lines
    await Bun.sleep(5)
  }
  throw new Error(`no ${line} in\n${(await jobLines(server)).join('\n')}`)
}
const quiet = () => {
  const spies = [spyOn(console, 'error'), spyOn(console, 'log'), spyOn(console, 'warn')]
  for (const spy of spies) spy.mockImplementation(() => {})
  return { end: () => spies.forEach((spy) => void spy.mockRestore()), spies }
}

for (const [driver, make] of [
  ['memory', () => memoryQueue()],
  ['database', () => databaseQueue(sqlite(join(dir, 'one.db')))],
] as const)
  test(`the jobs of a server (${driver}): their runs from zero, how long they took, and what waits`, async () => {
    const server = serverOf(make())
    const said = quiet()
    try {
      const first = await until(server, 'fyrqo_jobs_waiting 0')
      expect(first).toEqual([
        'fyrqo_jobs_waiting 0',
        'fyrqo_jobs_dead 0',
        'fyrqo_job_runs_total{job="mail",result="done"} 0',
        'fyrqo_job_runs_total{job="mail",result="failed"} 0',
        'fyrqo_job_runs_total{job="mail",result="retry"} 0',
        'fyrqo_job_runs_total{job="report",result="done"} 0',
        'fyrqo_job_runs_total{job="report",result="failed"} 0',
        'fyrqo_job_runs_total{job="report",result="retry"} 0',
      ])
      const before = Date.now() / 1000
      for (const what of ['mail', 'mail', 'mail 60000', 'report']) await send(server, what)
      await until(server, 'fyrqo_job_runs_total{job="mail",result="done"} 2')
      const lines = await until(server, 'fyrqo_jobs_dead 1')
      expect(lines).toContain('fyrqo_job_runs_total{job="report",result="retry"} 1')
      expect(lines).toContain('fyrqo_job_runs_total{job="report",result="failed"} 1')
      // The one that is due in a minute does not wait for anybody.
      expect(lines).toContain('fyrqo_jobs_waiting 0')
      expect(lines).toContain('fyrqo_job_duration_seconds_bucket{job="mail",le="1800"} 2')
      expect(lines).toContain('fyrqo_job_duration_seconds_bucket{job="report",le="+Inf"} 2')
      expect(lines).toContain('fyrqo_job_duration_seconds_count{job="report"} 2')
      const last = lines.filter((line) => line.startsWith('fyrqo_job_last_success'))
      expect(last).toHaveLength(1)
      const [, at] =
        /^fyrqo_job_last_success_timestamp_seconds\{job="mail"\} ([\d.]+)$/.exec(last[0] ?? '') ??
        []
      expect(Number(at)).toBeGreaterThanOrEqual(Math.floor(before))
      expect(Number(at)).toBeLessThanOrEqual(Date.now() / 1000 + 1)
    } finally {
      server.drain()
      await server.idle()
      said.end()
    }
  })

test('a job the build does not have has no name in the metrics', async () => {
  const queue = databaseQueue(sqlite(join(dir, 'unknown.db')))
  const old = Date.now() - 8 * 86_400_000
  await queue.push({ id: 'a', name: 'renamed-since', attempts: 0, runAt: old, createdAt: old })
  const server = serverOf(queue)
  const said = quiet()
  try {
    const lines = await until(server, 'fyrqo_job_runs_total{job="",result="failed"} 1')
    expect(lines.join('\n')).not.toContain('renamed-since')
    // The results it never had as well, as for every job.
    for (const result of ['done', 'retry'])
      expect(lines).toContain(`fyrqo_job_runs_total{job="",result="${result}"} 0`)
  } finally {
    server.drain()
    await server.idle()
    said.end()
  }
})

test('a queue that fails, hangs or cannot count: the other metrics come without the two numbers', async () => {
  const queue = memoryQueue()
  const { counts: _, ...plain } = queue
  let asked = 0
  let answer: () => Promise<[]> = async () => {
    throw new Error('connection reset')
  }
  const own: JobQueue = {
    ...queue,
    counts: () => {
      asked++
      return answer()
    },
  }
  const said = quiet()
  const servers = [serverOf(plain), serverOf(own)]
  try {
    const [without, failing] = servers
    if (!without || !failing) throw new Error('no servers')
    await Bun.sleep(5)
    for (const server of servers) {
      const lines = await jobLines(server)
      expect(lines[0]).toBe('fyrqo_job_runs_total{job="mail",result="done"} 0')
    }
    await jobLines(failing)
    const errors = said.spies[0]?.mock.calls.map((line) => line.join(' ')) ?? []
    expect(errors.filter((line) => line.includes('the queue did not count its jobs'))).toHaveLength(
      1,
    )
    // Many scrapes at once ask it once.
    asked = 0
    let end = (_: []): void => {}
    answer = () =>
      new Promise((resolve) => {
        end = resolve
      })
    const scrapes = Array.from({ length: 20 }, () => jobLines(failing))
    await Bun.sleep(5)
    end([])
    for (const lines of await Promise.all(scrapes)) expect(lines[0]).toBe('fyrqo_jobs_waiting 0')
    expect(asked).toBe(1)
    // A stop waits for none.
    answer = () => new Promise(() => {})
    const last = jobLines(failing)
    await Bun.sleep(1)
    failing.drain()
    expect((await last)[0]).toBe('fyrqo_job_runs_total{job="mail",result="done"} 0')
  } finally {
    for (const server of servers) {
      server.drain()
      await server.idle()
    }
    said.end()
  }
})

test('several workers: runs and queues in memory add up, a shared queue is counted once', async () => {
  const said = quiet()
  for (const shared of [false, true]) {
    const file = join(dir, `workers-${shared}.db`)
    const relay = workerRelay<number>((to, m) => lines[to]?.receive(structuredClone(m)))
    const lines = [0, 1, 2].map((id) =>
      Object.assign(
        workerLine((m) => relay.receive(id, structuredClone(m))),
        { id },
      ),
    )
    const queues = lines.map(() => (shared ? databaseQueue(sqlite(file)) : memoryQueue()))
    const now = Date.now()
    const later = { attempts: 0, runAt: now, createdAt: now }
    for (const [i, queue] of queues.entries()) {
      // Under a name that no build has, so it waits.
      await queue.push({ ...later, id: `w${i}`, name: 'other' })
    }
    const servers = queues.map((queue, i) => serverOf(queue, {}, { worker: lines[i] }))
    const [first, second] = servers
    if (!first || !second) throw new Error('no servers')
    try {
      for (const server of servers) await send(server, 'mail')
      const all = await until(first, 'fyrqo_job_runs_total{job="mail",result="done"} 3')
      expect(all).toContain('fyrqo_jobs_waiting 3')
      const last = all.find((line) => line.startsWith('fyrqo_job_last_success')) ?? ''
      // A time, and not the sum of three.
      expect(Number(last.split(' ')[1])).toBeLessThan(Date.now() / 1000 + 1)
      // One ends: what it ran stays, and its queue in memory is gone with it.
      second.drain()
      await second.idle()
      await second.stop(100)
      relay.gone(1)
      const left = await jobLines(first)
      expect(left).toContain('fyrqo_job_runs_total{job="mail",result="done"} 3')
      expect(left).toContain(`fyrqo_jobs_waiting ${shared ? 3 : 2}`)
      expect(left).toContain(last)
    } finally {
      for (const server of servers) {
        server.drain()
        await server.idle()
      }
    }
  }
  said.end()
})

test('several workers asked at the same time: each answer has the length of a shared queue', async () => {
  const said = quiet()
  // As between processes: what one says arrives later.
  const later = (arrives: () => void): void => void setTimeout(arrives, 1)
  const relay = workerRelay<number>((to, m) => later(() => lines[to]?.receive(m)))
  const lines = [0, 1].map((id) =>
    Object.assign(
      workerLine((m) => later(() => relay.receive(id, m))),
      { id },
    ),
  )
  const queue = databaseQueue(sqlite(join(dir, 'at-once.db')))
  const now = Date.now()
  await queue.push({ id: 'a', name: 'other', attempts: 0, runAt: now, createdAt: now })
  const servers = lines.map((line) => serverOf(queue, { jobs: 'off' }, { worker: line }))
  try {
    for (const server of servers) await until(server, 'fyrqo_jobs_waiting 1')
    for (let i = 0; i < 5; i++)
      for (const all of await Promise.all(servers.map(jobLines)))
        expect(all).toContain('fyrqo_jobs_waiting 1')
  } finally {
    for (const server of servers) server.drain()
    said.end()
  }
})

test('telemetry sends them too; an app without jobs has none of it', async () => {
  const said = quiet()
  const bodies: string[] = []
  const collector = async (url: unknown, init?: RequestInit) => {
    if (String(url).endsWith('/v1/metrics')) bodies.push(String(init?.body))
    return new Response('{}')
  }
  const queue = memoryQueue()
  const internals = { fetch: Object.assign(collector, { preconnect() {} }) }
  const server = serverOf(queue, { metrics: false, telemetry: { interval: 20 } }, internals)
  await send(server, 'mail')
  await send(server, 'report')
  const has = (text: string) => bodies.some((body) => body.includes(text))
  for (
    let i = 0;
    i < 200 &&
    !has(
      '"asInt":"1","attributes":[{"key":"job","value":{"stringValue":"report"}},{"key":"result","value":{"stringValue":"failed"}}]',
    );
    i++
  )
    await Bun.sleep(5)
  server.drain()
  await server.idle()
  await server.stop(500)
  said.end()
  const metrics = JSON.parse(bodies.at(-2) ?? '').resourceMetrics[0].scopeMetrics[0].metrics
  const names = metrics.map((m: { name: string }) => m.name)
  expect(names.slice(4)).toEqual([
    'fyrqo.jobs.waiting',
    'fyrqo.jobs.dead',
    'fyrqo.job.runs',
    'fyrqo.job.duration',
    'fyrqo.job.last_success',
  ])
  const duration = metrics[7].histogram.dataPoints[0]
  expect(duration.bucketCounts.map(Number).reduce((a: number, b: number) => a + b, 0)).toBe(1)
  expect(duration.count).toBe('1')
  // The database may be closed when the last metrics go out.
  expect(bodies.at(-1)).not.toContain('fyrqo.jobs.waiting')
  expect(bodies.at(-1)).toContain('fyrqo.job.runs')

  const plain = createServer(async () => new Response('x'), { metrics: true })
  expect(await jobLines(plain)).toEqual([])
})
