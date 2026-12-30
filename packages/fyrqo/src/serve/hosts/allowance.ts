import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { cgroupPaths, cpuAllowance, memoryAllowance, processAllowance } from '#config'
import { SERVER_RESERVE } from '#config/defaults'
import type { CpuClock, CpuClocks } from '../load.ts'
import type { ServeOptions } from '../types.ts'
import { machine } from './machine.ts'

function read(path: string) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

/** Startup only. Non-Linux and sandboxed hosts retain the runtime's reported CPU count. */
export function availableCpu(cores: number) {
  return cpuAllowance(cores, cgroupPaths(read('/proc/self/cgroup')), read)
}

/** Bytes of memory that this process may use, of the `total` of the machine. */
export const availableMemory = (total: number): number =>
  memoryAllowance(total, cgroupPaths(read('/proc/self/cgroup')), read)

/** How many processes, threads included, this one and its children may be. */
export const availableProcesses = (): number =>
  processAllowance(cgroupPaths(read('/proc/self/cgroup')), read)

/** What this runtime's `process` counts under `name`: user and system time together, in microseconds. */
function clock(name: 'cpuUsage' | 'threadCpuUsage'): CpuClock | undefined {
  const usage: unknown = Reflect.get(process, name)
  if (typeof usage !== 'function') return undefined
  const read = (): number => {
    const used: unknown = Reflect.apply(usage, process, [])
    if (typeof used !== 'object' || used === null) return 0
    return Number(Reflect.get(used, 'user')) + Number(Reflect.get(used, 'system'))
  }
  try {
    read()
    return read
  } catch {
    return undefined
  }
}

/** Node 20 can't tell the CPU time of one thread. It knows how long its event loop was busy. */
const loopClock: CpuClock = () => performance.eventLoopUtilization().active * 1000

/** The CPU time of this thread. */
export const threadClock = (): CpuClock => clock('threadCpuUsage') ?? loopClock

/**
 * What `server.reserve` measures with on `cores` cores; `undefined`, said once, where the CPU time can't be read.
 * `behind`: a server of ours in front looks at the machine, and lets in what comes here.
 */
export function cpuClocks(
  options: Pick<ServeOptions, 'reserve'>,
  cores: number,
  workers?: CpuClocks['workers'],
  behind = false,
): CpuClocks | undefined {
  if ((options.reserve ?? SERVER_RESERVE) <= 0) return undefined
  const all = clock('cpuUsage')
  const thread = threadClock()
  if (all)
    return { process: all, cores, thread, workers, machine: behind ? undefined : machine(read) }
  console.warn("[fyrqo] this host can't read the process's CPU time: server.reserve is off")
  return undefined
}
