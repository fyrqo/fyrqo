import { readFileSync, statfsSync } from 'node:fs'
import { availableParallelism, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import { cgroupPaths, cpuAllowance, memoryAllowance, percentage } from '#config'
import { bytes, type Resources } from './resource-options.ts'
import { onEachSignal } from './signals.ts'

export interface Capacity {
  cpu: number
  memory: number
  disk: number
  diskFree: number
  tasks?: number
  memoryFree?: number
}

function read(path: string) {
  try {
    return readFileSync(path, 'utf8').trim()
  } catch {
    return undefined
  }
}

/** Walk the ancestry since a child can say max while the parent has a finite ceiling. */
export function hostCapacity(dir: string, lookup = read): Capacity {
  const fs = statfsSync(dir)
  const result: Capacity = {
    cpu: availableParallelism(),
    memory: totalmem(),
    disk: fs.blocks * fs.bsize,
    diskFree: fs.bavail * fs.bsize,
  }
  if (process.platform !== 'linux') return result
  const paths = cgroupPaths(lookup('/proc/self/cgroup'))
  result.cpu = cpuAllowance(result.cpu, paths, lookup)
  result.memory = memoryAllowance(result.memory, paths, lookup)
  for (const path of paths) {
    const memory = Number(lookup(join(path, 'memory.max')))
    if (memory > 0) {
      // The kernel drops cached files when a process asks for memory: they count as free.
      const cached = /^inactive_file (\d+)$/m.exec(lookup(join(path, 'memory.stat')) ?? '')?.[1]
      const used = Number(lookup(join(path, 'memory.current'))) - Number(cached ?? 0)
      if (used >= 0)
        result.memoryFree = Math.min(result.memoryFree ?? memory, Math.max(0, memory - used))
    }
    const tasks = Number(lookup(join(path, 'pids.max')))
    if (tasks > 0) result.tasks = Math.min(result.tasks ?? tasks, tasks)
  }
  return result
}

function allocation(key: string, raw: number | string | undefined, total: number) {
  if (raw === undefined || raw === 'full') return total
  const value =
    typeof raw === 'number' ? raw : raw.endsWith('%') ? percentage(raw) * total : bytes(raw)
  if (!Number.isFinite(value) || value <= 0 || value > total)
    throw new Error(
      `resources.${key}: ${raw} exceeds available capacity (${total}) or cannot be determined`,
    )
  return value
}

/** Effective absolute allocations, separate from soft utilization targets. */
export function budget(input: Resources, capacity: Capacity) {
  const cpu = allocation('cpu', input.cpu, capacity.cpu)
  const memory = Math.floor(allocation('memory', input.memory, capacity.memory))
  const disk = Math.floor(allocation('disk', input.disk, capacity.disk))
  const usage = input.usage
  const share = !usage || usage === 'inherit' ? undefined : usage === 'full' ? 1 : percentage(usage)
  if (input.tasks && capacity.tasks && input.tasks > capacity.tasks)
    throw new Error('resources.tasks exceeds the parent limit')
  return {
    cpu,
    memory,
    disk,
    ...(share !== undefined
      ? {
          target: {
            cpu: cpu * share,
            memory: Math.floor(memory * share),
            disk: Math.floor(disk * share),
          },
        }
      : {}),
  }
}

/** Fail before launching an unconstrained process when a ceiling requires another provider. */
export function scopeProperties(input: Resources, capacity: Capacity, dir: string): string[] {
  const unsupported = [
    ...(input.disk && input.disk !== 'full' ? ['disk'] : []),
    ...(input.ingressRate ? ['ingressRate'] : []),
    ...(input.egressRate ? ['egressRate'] : []),
  ]
  if (unsupported.length)
    throw new Error(
      `This host scope cannot enforce ${unsupported.join(', ')}. Choose a deployment target that supports the requested quotas.`,
    )
  const limits = budget(input, capacity)
  const properties: string[] = []
  if (input.cpu && input.cpu !== 'full') {
    if (limits.cpu < 0.01) throw new Error('CPU quota too small for systemd')
    properties.push(`CPUQuota=${Math.floor(limits.cpu * 100)}%`)
  }
  if (input.memory && input.memory !== 'full') {
    properties.push(`MemoryMax=${limits.memory}`)
    if (limits.target && limits.target.memory < limits.memory)
      properties.push(`MemoryHigh=${limits.target.memory}`)
  }
  if (input.cpuSet) properties.push(`AllowedCPUs=${input.cpuSet.replaceAll(',', ' ')}`)
  if (input.tasks) properties.push(`TasksMax=${input.tasks}`)
  if (input.swap && input.swap !== 'full')
    properties.push(`MemorySwapMax=${input.swap === 'off' ? 0 : bytes(input.swap)}`)
  if (input.readRate) properties.push(`IOReadBandwidthMax=${dir} ${bytes(input.readRate, true)}`)
  if (input.writeRate) properties.push(`IOWriteBandwidthMax=${dir} ${bytes(input.writeRate, true)}`)
  if (input.readIops) properties.push(`IOReadIOPSMax=${dir} ${input.readIops}`)
  if (input.writeIops) properties.push(`IOWriteIOPSMax=${dir} ${input.writeIops}`)
  return properties
}

export function hardLimits(options: Resources) {
  return Object.entries(options).some(
    ([key, value]) =>
      !['usage', 'workers', 'buildJobs'].includes(key) && value !== undefined && value !== 'full',
  )
}

/** A transient user scope contains the build, workers and child processes. No privileged fallback. */
export async function runLimited(
  root: string,
  options: Resources,
  args: string[],
): Promise<boolean> {
  if (!hardLimits(options)) return false
  if (process.platform !== 'linux')
    throw new Error('Hard resource limits require a capable target or a Linux user scope')
  const scope = process.env.FYRQO_TRANSIENT_SCOPE
  if (
    scope &&
    /^fyrqo-[a-z0-9]+\.scope$/.test(scope) &&
    read('/proc/self/cgroup')?.endsWith(`/${scope}`)
  )
    return false
  if (scope) throw new Error('Cannot confirm transient resource scope membership')
  const properties = scopeProperties(options, hostCapacity(root), root)
  if (!properties.length) return false
  const unit = `fyrqo-${crypto.randomUUID().replaceAll('-', '')}.scope`
  const bin = resolve(import.meta.dir, '../../bin/fyrqo.ts')
  const child = Bun.spawn(
    [
      'systemd-run',
      '--user',
      '--scope',
      `--unit=${unit}`,
      '--quiet',
      ...properties.map((p) => `--property=${p}`),
      '--',
      process.execPath,
      bin,
      ...args,
    ],
    {
      env: { ...process.env, FYRQO_TRANSIENT_SCOPE: unit },
      stdin: 'inherit',
      stdout: 'inherit',
      stderr: 'inherit',
    },
  )
  const remove = onEachSignal((signal) => child.kill(signal))
  try {
    process.exitCode = await child.exited
  } finally {
    remove()
  }
  return true
}
