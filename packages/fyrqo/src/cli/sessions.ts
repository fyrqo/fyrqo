import { readdirSync, rmSync } from 'node:fs'
import { join, sep } from 'node:path'

/** Whether a process with this number runs on this machine. */
export function isRunning(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e instanceof Error && 'code' in e && e.code === 'EPERM'
  }
}

/** Removes build folders left by dev servers that are no longer running. */
export function removeStaleSessions(devRoot: string): void {
  let entries: string[] = []
  try {
    entries = readdirSync(devRoot)
  } catch {
    return
  }
  for (const name of entries)
    if (!isRunning(Number(name))) rmSync(join(devRoot, name), { recursive: true, force: true })
}

/** Drop Bun's references to the generated ESM modules. The running handler keeps its own references. */
export function releaseBuildModules(outDir: string): void {
  // API, job, loading and store discovery import the bundle with distinct query strings.
  const prefix = outDir + sep
  for (const id of Object.keys(require.cache)) {
    if (id.startsWith(prefix)) delete require.cache[id]
  }
}
