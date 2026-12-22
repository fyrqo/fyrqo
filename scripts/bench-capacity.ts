/** Server capacity on Linux. Use one server and one request mix at a time, including every child in the sample. */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { join } from 'node:path'
import { SERVER_RESERVE } from '../packages/fyrqo/src/config/defaults.ts'
import type { ServeOptions } from '../packages/fyrqo/src/serve/types.ts'
import { startLocal } from './local-server.ts'

export interface BenchServer {
  name: string
  start: (port: number, workers?: string, dir?: string) => Bun.Subprocess
}

export interface Window {
  ok: number
  busy: number
  p99: number
  elapsed: number
}
interface Snapshot {
  ticks: number
  mb: number
  processes: number
}
const TARGET = 1 - SERVER_RESERVE
const TIMEOUT = 3000
const P99_LIMIT = 1000
const HEADERS = { 'accept-encoding': 'identity' }
const CLOSE = { ...HEADERS, connection: 'close' }
const paths = {
  static: '/favicon.svg',
  html: '/',
  json: '/api/users/1b4e28ba-2fa1-11d2-883f-0016d3cca427',
}

/** Read aggregate user + kernel time, and RSS in MiB. stat field 2 can itself contain spaces or parentheses. */
export function processReading(stat: string, status: string): Snapshot {
  const fields = stat
    .slice(stat.lastIndexOf(')') + 2)
    .trim()
    .split(/\s+/)
  const ticks = Number(fields[11]) + Number(fields[12])
  const mb = Number(/^VmRSS:\s+(\d+)\s+kB/m.exec(status)?.[1]) / 1024
  if (!Number.isFinite(ticks + mb) || ticks < 0 || mb <= 0)
    throw new Error('Unable to read server CPU and RSS')
  return { ticks, mb, processes: 1 }
}

export function snapshot(pid: number): Snapshot {
  const dir = `/proc/${pid}`
  const read = (s: string) => readFileSync(join(dir, s), 'utf8')
  const total = processReading(read('stat'), read('status'))
  // A cluster supervisor forks its workers from the main thread.
  for (const id of read(`task/${pid}/children`).trim().split(/\s+/).filter(Boolean)) {
    const child = snapshot(Number(id))
    total.ticks += child.ticks
    total.mb += child.mb
    total.processes += child.processes
  }
  return total
}

/** Only successful requests enter the latency distribution. Rejections must be explicit retryable 503s. */
export async function windowOf(url: string, connections: number, ms: number): Promise<Window> {
  const hist = new Uint32Array(TIMEOUT + 1)
  let ok = 0
  let busy = 0
  let issued = 0
  const start = performance.now()
  await Promise.all(
    Array.from({ length: connections }, async () => {
      const signal = AbortSignal.timeout(Math.ceil(ms) + TIMEOUT)
      while (performance.now() - start < ms) {
        const t = performance.now()
        // Linux assigns a connection to one worker for its lifetime. Rotate a small fraction so
        // the first few sockets (possibly all on the first worker up) don't decide the whole run.
        issued++
        const res = await fetch(url, {
          signal,
          headers: issued % 100 === 0 ? CLOSE : HEADERS,
          redirect: 'manual',
        })
        const body = await res.arrayBuffer()
        const latency = performance.now() - t
        if (latency > TIMEOUT) throw new Error(`${url} took ${latency.toFixed(1)} ms`)
        if (res.status === 503 && /^\d+$/.test(res.headers.get('retry-after') ?? '')) {
          busy++
          continue
        }
        if (res.status !== 200 || !body.byteLength)
          throw new Error(`${url} unexpected ${res.status} (${body.byteLength} bytes)`)
        ok++
        const bucket = Math.ceil(latency)
        hist[bucket] = (hist[bucket] ?? 0) + 1
      }
    }),
  )
  let left = Math.ceil(ok * 0.99)
  const p99 = hist.findIndex((n) => {
    left -= n
    return left <= 0
  })
  return { ok, busy, elapsed: performance.now() - start, p99 }
}

/** Always check absolute limits in addition to the release-relative throughput comparison. */
export function assess(
  normal: Window,
  stress: Window,
  before: Snapshot,
  after: Snapshot,
  tickRate: number,
  cores: number,
): Record<string, number> {
  const cpu = ((after.ticks - before.ticks) * 1000) / (tickRate * stress.elapsed * cores)
  const growth = after.mb - before.mb
  if (!normal.ok || !stress.ok) throw new Error('No successful replies')
  if (normal.p99 > P99_LIMIT || stress.p99 > P99_LIMIT)
    throw new Error(`p99 exceeded ${P99_LIMIT} ms`)
  if (!Number.isFinite(cpu) || cpu < 0 || cpu > TARGET + 0.05)
    throw new Error(`CPU share ${cpu} outside the reserve sampling tolerance`)
  if (after.processes !== before.processes) throw new Error('Worker count changed under load')
  if (growth > 48 * after.processes)
    throw new Error(`RSS grew by ${growth} MiB during the measured window`)
  return {
    'ms per request': normal.elapsed / normal.ok,
    'normal p99 ms': normal.p99,
    'normal 503': normal.busy,
    'load ms per request': stress.elapsed / stress.ok,
    'load p99 ms': stress.p99,
    'load 503': stress.busy,
    'load CPU %': cpu * 100,
    'load RSS MiB': after.mb,
    'load RSS growth MiB': Math.max(0, growth),
  }
}

/** These HTTP-only samples never start an SSE session. Measure automatic workers on both revisions. */
export function capacitySettings(opts: ServeOptions): ServeOptions {
  return {
    ...opts,
    ...(opts.perProcess && { perProcess: opts.perProcess.filter((kind) => kind !== 'sse') }),
    reserve: SERVER_RESERVE,
    reserveInterval: 125,
    queue: 8,
  }
}

/** Stage benchmark settings privately. No build output is overwritten. */
function stage(dist: string, root: string) {
  symlinkSync(join(dist, 'client'), join(root, 'client'), 'dir')
  const server = join(root, 'server')
  mkdirSync(server)
  for (const file of readdirSync(join(dist, 'server'))) {
    if (file !== 'serve.json') symlinkSync(join(dist, 'server', file), join(server, file))
  }
  const opts: ServeOptions = JSON.parse(readFileSync(join(dist, 'server', 'serve.json'), 'utf8'))
  writeFileSync(join(server, 'serve.json'), JSON.stringify(capacitySettings(opts)))
}

/** Refuse a client-side concurrency cap that would silently throttle the load generator. */
export function surgeConnections(connections: number, limit: string | undefined): number {
  const surge = Math.min(256, Math.max(64, connections * 12))
  const max = Number(limit)
  if (max > 0 && max < surge)
    throw new Error(
      `Capacity needs ${surge} concurrent requests. BUN_CONFIG_MAX_HTTP_REQUESTS is ${max}.`,
    )
  return surge
}

/** A fresh host per row keeps pooled connections from a surge out of the next route's normal sample. */
export async function* capacityCases(servers: readonly BenchServer[], sandbox: string) {
  for (const server of servers) {
    for (const workers of ['1', 'auto']) {
      for (const [kind, path] of Object.entries(paths)) {
        const { proc, origin } = await startLocal(
          server.name,
          (p) => server.start(p, workers, sandbox),
          '/',
        )
        try {
          yield {
            key: `${server.name} ${workers} ${kind}`,
            url: origin + path,
            pid: proc.pid,
            clustered: server.name === 'ts (bun)' && workers === 'auto',
          }
        } finally {
          proc.kill()
          await proc.exited
        }
      }
    }
  }
}

/** Measure normal and surge traffic on each route using the same bounds for both revisions. */
export async function capacityBench(
  servers: readonly BenchServer[],
  dist: string,
  seconds: number,
  connections: number,
): Promise<Record<string, number>> {
  if (process.platform !== 'linux') throw new Error('The capacity benchmark needs Linux /proc')
  if (
    !Number.isFinite(seconds) ||
    seconds < 1 ||
    !Number.isInteger(connections) ||
    connections < 1 ||
    connections > 128
  )
    throw new Error('Use at least 1 second and 1 to 128 normal connections')
  const surge = surgeConnections(connections, process.env.BUN_CONFIG_MAX_HTTP_REQUESTS)
  const clock = Bun.spawnSync(['getconf', 'CLK_TCK'])
  const ticks = Number(clock.stdout.toString())
  if (!Number.isFinite(ticks) || ticks < 1) throw new Error('getconf CLK_TCK failed')
  const cores = availableParallelism()
  const sandbox = mkdtempSync(join(tmpdir(), 'fyrqo-capacity-'))
  const measures: Record<string, number> = {}
  try {
    stage(dist, sandbox)
    for await (const { key, url, pid, clustered } of capacityCases(servers, sandbox)) {
      await windowOf(url, connections, 500)
      const normal = await windowOf(url, connections, seconds * 1000)
      await windowOf(url, surge, 1000)
      const before = snapshot(pid)
      const stress = await windowOf(url, surge, seconds * 1000)
      const after = snapshot(pid)
      if (clustered && cores > 1 && after.processes < 2)
        throw new Error('Automatic workers missing from the sample')
      for (const [stat, v] of Object.entries(assess(normal, stress, before, after, ticks, cores)))
        measures[`${key}: ${stat}`] = v
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true })
  }
  return measures
}
