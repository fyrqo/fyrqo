import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/** Removes build folders left by dev servers that are no longer running. */
export function removeStaleSessions(devRoot: string): void {
  let entries: string[] = []
  try {
    entries = readdirSync(devRoot)
  } catch {
    return
  }
  for (const name of entries) {
    const pid = Number(name)
    let alive = false
    if (Number.isInteger(pid) && pid > 0) {
      try {
        process.kill(pid, 0)
        alive = true
      } catch (e) {
        alive = (e as { code?: string }).code === 'EPERM'
      }
    }
    if (!alive) rmSync(join(devRoot, name), { recursive: true, force: true })
  }
}
