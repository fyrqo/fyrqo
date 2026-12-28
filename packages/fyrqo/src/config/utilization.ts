/** Positive share of the effective allocation. */
export function percentage(input: string): number {
  if (!/^\d+(?:\.\d+)?%$/.test(input)) throw new Error('expected a percentage such as 90%')
  const n = Number(input.slice(0, -1))
  if (!(n > 0 && n <= 100)) throw new Error('percentage must be greater than 0 and at most 100')
  return n / 100
}

export function reserveFor(value: string): number | undefined {
  if (value === 'inherit') return undefined
  return value === 'full' ? 0 : 1 - percentage(value)
}

/** Paths from a Linux v2 cgroup through every enclosing limit, even in a cgroup namespace. */
export function cgroupPaths(membership: string | undefined): string[] {
  const own = membership
    ?.split('\n')
    .find((s) => s.startsWith('0::/'))
    ?.slice(4)
  if (own === undefined) return []
  const parts = own.split('/').filter(Boolean)
  if (parts.some((p) => p === '.' || p === '..')) return ['/sys/fs/cgroup']
  const paths = ['/sys/fs/cgroup']
  for (const part of parts) paths.push(`${paths.at(-1)}/${part}`)
  return paths
}

/** The memory of the machine in bytes, or the least that a group this process is in may use. */
export const memoryAllowance = (
  total: number,
  paths: readonly string[],
  read: (file: string) => string | undefined,
): number =>
  Math.min(total, ...paths.map((path) => Number(read(`${path}/memory.max`))).filter((n) => n > 0))

/**
 * How many processes, threads included, this one and its children may be: the least of what the user, the machine and a
 * group they are in allow. `Infinity` where nothing says so.
 */
export function processAllowance(
  paths: readonly string[],
  read: (file: string) => string | undefined,
): number {
  const user = /^Max processes +(\d+)/m.exec(read('/proc/self/limits') ?? '')?.[1]
  const all = [user, read('/proc/sys/kernel/pid_max'), ...paths.map((p) => read(`${p}/pids.max`))]
  return Math.min(...all.map(Number).filter((n) => n > 0))
}

/** Kernel quotas can be fractional even though worker counts are integers. */
export function cpuAllowance(
  cores: number,
  paths: readonly string[],
  read: (file: string) => string | undefined,
) {
  let available = cores
  for (const path of paths) {
    const [quota, period] = read(`${path}/cpu.max`)?.trim().split(/\s+/).map(Number) ?? []
    if (quota && period && quota > 0 && period > 0) available = Math.min(available, quota / period)
  }
  return available
}
