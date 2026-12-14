/**
 * The server soak (RFC 0017): many requests to a running examples/basic server (pages, an ISR page, streams, an API,
 * a 404, and a stream the client gives up on every so often), with the server's resident memory read as they go.
 * Memory that only climbs is a leak; one that settles once caches fill is not. Used by `e2e/soak.test.ts` (the TS
 * server on Bun and Node) and `scripts/rust-parity.ts` (the Rust binary). Linux: memory is read from `/proc`.
 */
import { readFileSync } from 'node:fs'

export interface SoakOptions {
  requests: number
  /** Requests on their way at once. */
  concurrency: number
  /** Every this many, a streamed page the client aborts once its first part arrives. */
  abortEvery: number
  /** Requests before memory is first read: the server compiles, and its caches fill. */
  warmUp: number
}

/** Node's memory climbs for its first 6,000 or so requests as V8 sizes its heap, so the warm-up is well past that. */
export const SOAK: SoakOptions = {
  requests: 40_000,
  concurrency: 32,
  abortEvery: 50,
  warmUp: 10_000,
}

/**
 * The most the server's memory may grow from the first third of the soak (after the warm-up) to the last third, in
 * bytes, comparing the median reading of each. About 20,000 requests lie between them, so this catches a server that
 * keeps 1.2 KB or more per request (one that kept each aborted stream's compressor, about 200 KB, grows by 80 MB),
 * while resident memory's ups and downs (about 10 MB on Node) stay under it. Smaller leaks are the unit leak tests'
 * job, at 16 bytes a run.
 */
export const MAX_SOAK_GROWTH = 24 * 1024 * 1024

/** The paths a soak asks for, in turn: examples/basic's pages, an ISR page, a stream, an API and a 404. */
const PATHS = [
  '/',
  '/counter',
  '/news',
  '/stream?slow=2',
  '/search?q=a&page=2',
  '/api/notes',
  '/missing',
]

/** A process's resident memory, in bytes. */
export function residentBytes(pid: number): number {
  const kb = /VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1]
  if (kb === undefined) throw new Error(`no memory reading for process ${pid}`)
  return Number(kb) * 1024
}

async function one(origin: string, i: number, options: SoakOptions): Promise<void> {
  if (i % options.abortEvery === 0) {
    // A visitor who leaves mid-page: the server must let go of the render it had started.
    const abort = new AbortController()
    try {
      const res = await fetch(`${origin}/stream?slow=200`, {
        signal: abort.signal,
        headers: { accept: 'text/html' },
      })
      await res.body?.getReader().read()
      abort.abort()
    } catch {
      // The abort itself.
    }
    return
  }
  const res = await fetch(`${origin}${PATHS[i % PATHS.length]}`, {
    headers: { accept: 'text/html' },
  })
  await res.arrayBuffer()
  if (res.status >= 500) throw new Error(`${PATHS[i % PATHS.length]}: ${res.status}`)
}

/** Runs the soak against `origin`, served by process `pid`, and gives its memory readings, oldest first. */
export async function soak(
  origin: string,
  pid: number,
  options: SoakOptions = SOAK,
): Promise<number[]> {
  const readings: number[] = []
  const every = Math.max(1, Math.floor((options.requests - options.warmUp) / 30))
  let next = 0
  const worker = async (): Promise<void> => {
    for (let i = next++; i < options.requests; i = next++) {
      await one(origin, i, options)
      if (i >= options.warmUp && (i - options.warmUp) % every === 0)
        readings.push(residentBytes(pid))
    }
  }
  await Promise.all(Array.from({ length: options.concurrency }, worker))
  return readings
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

/** How much the median reading of the last third is above that of the first third, in bytes. */
export function growth(readings: readonly number[]): number {
  const third = Math.max(1, Math.floor(readings.length / 3))
  return median(readings.slice(-third)) - median(readings.slice(0, third))
}

/** A soak's verdict: the readings of each round, and how much memory grew in the one that decided. */
export interface Verdict {
  settled: boolean
  /** Bytes: within the first round, or within the second when there was one. */
  grew: number
  rounds: number[][]
}

/**
 * Whether memory settles: it grows less than `MAX_SOAK_GROWTH` over a soak, or, when it grows more, it grows less than
 * that within a second soak of the same length. A leak grows by as much in every round (the bound catches 1.2 KB a
 * request in each); an allocator still sizing its arenas settles, if slowly: the Rust binary on a busy machine read
 * 257, 254, 277, 278, 279, 280, 279, 288, 285, 283 MB every 20,000 requests, with first rounds up to 31 MB.
 */
export async function settles(
  origin: string,
  pid: number,
  options: SoakOptions = SOAK,
): Promise<Verdict> {
  const first = await soak(origin, pid, options)
  const verdict = judge([first])
  if (verdict.settled) return verdict
  // The second round needs no warm-up: the first was one.
  return judge([first, await soak(origin, pid, { ...options, warmUp: 0 })])
}

/** The verdict on a soak's rounds of readings (see `settles`): the second decides when there is one. */
export function judge(rounds: readonly (readonly number[])[]): Verdict {
  const [first = [], second] = rounds
  const copy = rounds.map((r) => [...r])
  if (!second) {
    const grew = growth(first)
    return { settled: grew < MAX_SOAK_GROWTH, grew, rounds: copy }
  }
  const again = growth(second)
  return { settled: again < MAX_SOAK_GROWTH, grew: again, rounds: copy }
}

/** The readings in MB, a line per round: shown when a soak fails, they tell a climb from noise. */
export function describe(verdict: Verdict): string {
  return verdict.rounds.map((r) => r.map((b) => (b / 2 ** 20).toFixed(0)).join(' ')).join('\n')
}
