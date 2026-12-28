/** What a server uses, from Linux's `/proc`. */
import { readdirSync, readFileSync } from 'node:fs'

/** Linux counts processor time in hundredths of a second for programs (`USER_HZ`), on every machine. */
const TICK_MICROS = 10_000

const read = (path: string): string => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    // The process has ended since it was listed.
    return ''
  }
}

const threads = (pid: number): string[] => {
  try {
    return readdirSync(`/proc/${pid}/task`)
  } catch {
    return []
  }
}

/** The process and all below it. */
export function family(pid: number): number[] {
  const children = threads(pid)
    .flatMap((thread) => read(`/proc/${pid}/task/${thread}/children`).split(' '))
    .filter(Boolean)
    .map(Number)
  return [pid, ...children.flatMap(family)]
}

/**
 * The busy ticks of these processors in the text of `/proc/stat`. A server has processors of its own here, so this is
 * its time, and none is lost: a program that answers in short-lived processes takes their time out of its own counters
 * when nobody waits for them to end, as Duoryn's do.
 */
export function busyTicks(stat: string, cpus: number[]): number {
  return cpus.reduce((sum, cpu) => {
    const line = new RegExp(`^cpu${cpu} (.*)$`, 'm').exec(stat)?.[1]
    if (line === undefined) throw new Error(`/proc/stat has no processor ${cpu}`)
    // Idle and waiting for the disk (3, 4) are not busy, and what another guest took (7) is not ours.
    const [user = 0, nice = 0, system = 0, , , irq = 0, softirq = 0] = line.split(' ').map(Number)
    return sum + user + nice + system + irq + softirq
  }, 0)
}

/** Microseconds that these processors have been busy so far. */
export const cpuMicros = (cpus: number[]): number =>
  busyTicks(readFileSync('/proc/stat', 'utf8'), cpus) * TICK_MICROS

/** KiB of memory in the text of `/proc/<pid>/smaps_rollup`: what processes share counts for each in part. */
export const memoryKiB = (rollup: string): number =>
  Number(/^Pss:\s+(\d+) kB$/m.exec(rollup)?.[1] ?? 0)

/** MiB of memory that the family holds now. */
export const memoryMiB = (pid: number): number =>
  family(pid).reduce((sum, one) => sum + memoryKiB(read(`/proc/${one}/smaps_rollup`)), 0) / 1024
