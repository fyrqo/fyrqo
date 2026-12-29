/** How busy the machine is, or the container that the server is in (RFC 0026): what `server.reserve` goes by. */
import { cpus, freemem, platform, totalmem } from 'node:os'
import { performance } from 'node:perf_hooks'
import { cgroupPaths } from '#config'
import type { Load, Machine } from '../load.ts'

type Read = (file: string) => string | undefined

/** What was used of something since it began to count, and how much there was. */
interface Count {
  used: number
  all: number
  cores: number
}

/** The processors that a list as `0-3,8` names. */
export function listedCpus(list: string): Set<number> {
  const all = new Set<number>()
  for (const part of list.split(',')) {
    const [first = Number.NaN, last = first] = part.split('-').map(Number)
    for (let cpu = first; cpu <= last; cpu++) all.add(cpu)
  }
  return all
}

/** The time of the processors that this process may run on, in ticks. Work with a lower priority (`nice`) gives way by itself. */
function ofProcessors(read: Read): Count | undefined {
  const lines = read('/proc/stat')?.matchAll(/^cpu(\d+) (.+)$/gm)
  if (!lines) return undefined
  const list = /^Cpus_allowed_list:\s*(\S+)/m.exec(read('/proc/self/status') ?? '')?.[1]
  const allowed = list ? listedCpus(list) : undefined
  const sum: Count = { used: 0, all: 0, cores: 0 }
  for (const [, cpu, times = ''] of lines) {
    if (allowed && !allowed.has(Number(cpu))) continue
    const [user = 0, nice = 0, system = 0, idle = 0, wait = 0, irq = 0, soft = 0, steal = 0] = times
      .split(' ')
      .map(Number)
    const used = user + system + irq + soft + steal
    sum.used += used
    sum.all += used + nice + idle + wait
    sum.cores++
  }
  return sum.cores > 0 ? sum : undefined
}

/** The same where there is no `/proc`, from the runtime. */
function ofRuntime(): Count | undefined {
  const sum: Count = { used: 0, all: 0, cores: 0 }
  for (const { times } of cpus()) {
    const used = times.user + times.sys + times.irq
    sum.used += used
    sum.all += used + times.nice + times.idle
    sum.cores++
  }
  return sum.all > 0 ? sum : undefined
}

/** The time that a group with a quota has used, of what its quota gave it until now. */
function ofGroup(path: string, read: Read, now: number): Count | undefined {
  const [quota = 0, period = 0] = read(`${path}/cpu.max`)?.trim().split(/\s+/).map(Number) ?? []
  const used = Number(/^usage_usec (\d+)/m.exec(read(`${path}/cpu.stat`) ?? '')?.[1])
  if (!(quota > 0 && period > 0 && used >= 0)) return undefined
  const cores = quota / period
  return { used, all: now * 1000 * cores, cores }
}

/** The part of the memory in use that nothing can give back at once: files that the system keeps in it do not count. */
function memoryUse(paths: readonly string[], read: Read): number | undefined {
  const shares: number[] = []
  const about = read('/proc/meminfo')
  const [total, free] = ['MemTotal', 'MemAvailable'].map((name) =>
    Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(about ?? '')?.[1]),
  )
  if (total && free !== undefined && free >= 0) shares.push(1 - free / total)
  // What macOS calls free leaves out what it can free at once.
  else if (platform() === 'win32') shares.push(1 - freemem() / totalmem())
  for (const path of paths) {
    const most = Number(read(`${path}/memory.max`))
    const used = Number(read(`${path}/memory.current`))
    if (!(most > 0 && used > 0)) continue
    const files = Number(/^inactive_file (\d+)/m.exec(read(`${path}/memory.stat`) ?? '')?.[1] ?? 0)
    shares.push((used - files) / most)
  }
  return shares.length > 0 ? Math.max(...shares) : undefined
}

/** Looks at the machine and at each group with a limit; gives the fullest of them since the last look. */
export function machine(read: Read): Machine {
  const paths = cgroupPaths(read('/proc/self/cgroup'))
  const counts = (): (Count | undefined)[] => {
    const now = performance.now()
    return [ofProcessors(read) ?? ofRuntime(), ...paths.map((path) => ofGroup(path, read, now))]
  }
  let last = counts()
  return () => {
    const next = counts()
    const load: Load = { memory: memoryUse(paths, read) }
    for (const [i, now] of next.entries()) {
      const before = last[i]
      if (!now || !before || now.all <= before.all) continue
      const share = Math.min(1, (now.used - before.used) / (now.all - before.all))
      if (!load.cpu || share > load.cpu.share) load.cpu = { share, cores: now.cores }
    }
    last = next
    return load
  }
}
