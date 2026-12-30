/** The one look in the background at how busy the machine is, which tells `Capacity` how many new requests may start. */
import {
  CAPACITY_INTERVAL,
  CAPACITY_LATE,
  CAPACITY_NEAR,
  LIMIT_REQUESTS,
  SERVER_QUEUE_TIME,
  SERVER_RESERVE,
} from '#config/defaults'
import { Capacity } from './capacity.ts'
import type { ServeOptions } from './types.ts'

/** How a host reads the CPU time its process or a thread of it has used, in microseconds. */
export type CpuClock = () => number

/** How full the machine is, or the container: the fuller of the two. */
export interface Load {
  /** The part of these `cores` that was busy since the last look, whoever used them. */
  cpu?: { share: number; cores: number }
  /** The part of the memory in use. */
  memory: number | undefined
}

/** Looks at the machine; what it can't read is left out. */
export type Machine = () => Load

/** What a host measures its server with. */
export interface CpuClocks {
  /** The time of the whole process, with its helper threads (`process.cpuUsage`). */
  process: CpuClock
  /** The cores this process may use: the machine's, over the number of workers. */
  cores: number
  /** The time of the one thread that answers. */
  thread: CpuClock
  /** Where each worker is a process of its own: how many they are, and what all of them use. */
  workers?: { count: number; used: ShareSum } | undefined
  /**
   * Where the workers are threads of one process: while `apart()`, it has threads for long calculations too, whose time
   * is not that of the workers. Then only their own counts, and `used` gives what all of them use of `cores`.
   */
  threads?: { apart(): boolean; used: ShareSum } | undefined
  /** The whole machine, other programs included. Without it the server knows its own use only. */
  machine?: Machine | undefined
}

/** Tells the other workers this one's share of its cores, and gives the sum of all; `undefined` when nobody answers. */
export type ShareSum = (share: number) => Promise<number | undefined>

/**
 * `own`, the server's share of its cores, as it would be if it had the machine alone: what other programs use leaves
 * less for it. It keeps half of what it could have without them, however much they use: they would take what it leaves,
 * and the site would be gone while the machine is as full as before.
 */
export function shareBeside(others: number, own: number, target: number): number {
  return (own * target) / Math.max(target - others, target / 2)
}

/**
 * Measures every `interval` milliseconds (`server.reserveInterval`), and `CAPACITY_NEAR` times as often near the limit,
 * so that requests are let in again soon. The reserve is the machine's: a worker that has more to do than the others may
 * use what they leave, so the share is that of all of them. Returns a stop function; the timer never keeps the process
 * alive on its own. `looked` hears how late each look was, and says
 * whether the next one should be soon.
 */
export function watchLoad(
  capacity: Capacity,
  clocks: CpuClocks,
  interval: number,
  looked?: (late: number) => boolean,
): () => void {
  const { target } = capacity
  const { workers } = clocks
  const count = workers?.count ?? 1
  const read = () => ({
    wall: performance.now() * 1000,
    process: clocks.process(),
    thread: clocks.thread(),
  })
  let last = read()
  let others = 0
  let every = interval
  /** What this look was asked for with: `every` changes meanwhile. */
  let asked = interval
  let stopped = false
  let warned = false
  let timer: ReturnType<typeof setTimeout>
  /** Between 0 and 1, spread evenly (by the golden ratio). */
  let beat = 0

  const look = (): void => {
    const now = read()
    const load = clocks.machine?.()
    const wall = now.wall - last.wall
    const threads = clocks.threads?.apart() ? clocks.threads : undefined
    const time = threads ? now.thread - last.thread : now.process - last.process
    const share = time / (wall * Math.max(clocks.cores, 0.01))
    const thread = (now.thread - last.thread) / wall
    const late = wall / 1000 - asked
    last = now
    const watching = looked?.(late) === true
    if (load?.memory !== undefined) {
      capacity.memory(load.memory)
      if (load.memory >= target && !warned) {
        warned = true
        const full = Math.round(load.memory * 100)
        console.warn(`[fyrqo] ${full}% of the memory is in use: new requests wait (server.reserve)`)
      }
    }
    const measured = (own: number): void => {
      if (load?.cpu) {
        const mine = (own * clocks.cores * count) / load.cpu.cores
        // The system counts in hundredths of a second: the mean of two looks is steadier.
        others = (others + Math.max(0, load.cpu.share - mine)) / 2
      }
      const seen = shareBeside(others, own, target)
      const near = capacity.holds || seen > target / 2 || watching
      every = near ? interval / CAPACITY_NEAR : interval
      capacity.adjust(seen, thread, late)
    }
    const sum = threads ? threads.used(share) : workers?.used(share)
    // A thread that is late waits for no answer.
    if (!sum || late > CAPACITY_LATE) measured(share)
    else void sum.then((all) => measured(all === undefined ? share : all / (threads ? 1 : count)))
    if (!stopped) again()
  }
  const again = (): void => {
    // Not in an even beat: calculations have one too, and each look could come at the same moment of one.
    beat = (beat + 0.618) % 1
    asked = every * (0.75 + beat / 2)
    timer = setTimeout(look, asked)
    // Node and Bun return an object with `unref`; Deno a number.
    const handle: unknown = timer
    const unref: unknown =
      typeof handle === 'object' && handle !== null ? Reflect.get(handle, 'unref') : undefined
    if (typeof unref === 'function') Reflect.apply(unref, handle, [])
  }
  again()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}

/** What new requests of a server wait at, and what stops its looks. Without a reserve and a limit there is nothing. */
export function gateOf(
  options: ServeOptions,
  given: {
    capacity?: Capacity
    cpu?: CpuClocks | undefined
    looked?: ((late: number) => boolean) | undefined
  },
): { capacity: Capacity | null; unwatch: (() => void) | null } {
  const reserve = options.reserve ?? SERVER_RESERVE
  const requests = options.limits?.requests ?? LIMIT_REQUESTS
  const { cpu } = given
  const watched = reserve > 0 && cpu !== undefined
  const patience = options.queueTime ?? SERVER_QUEUE_TIME
  const capacity =
    given.capacity ??
    (requests > 0 || watched
      ? new Capacity(reserve, options.queue, requests || undefined, patience)
      : null)
  const interval = Math.max(1, options.reserveInterval ?? CAPACITY_INTERVAL)
  return {
    capacity,
    unwatch: capacity && watched ? watchLoad(capacity, cpu, interval, given.looked) : null,
  }
}
