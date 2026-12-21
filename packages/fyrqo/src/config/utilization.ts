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
