import { readFileSync } from 'node:fs'
import { cgroupPaths, cpuAllowance } from '#config'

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
