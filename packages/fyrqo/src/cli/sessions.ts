import { readdirSync, rmSync } from 'node:fs'
import { join, sep } from 'node:path'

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

/** Drop Bun's references to the generated ESM modules. The running handler keeps its own references. */
export function releaseBuildModules(outDir: string): void {
  // API, job, loading and store discovery import the bundle with distinct query strings.
  const prefix = outDir + sep
  for (const id of Object.keys(require.cache)) {
    if (id.startsWith(prefix)) delete require.cache[id]
  }
}
