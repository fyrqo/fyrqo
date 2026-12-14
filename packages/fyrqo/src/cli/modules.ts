import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The modules of a convention's folder (`src/channels`, `src/jobs`), one feature each, named by their file:
 * `<name>.ts`, without declarations and tests, sorted.
 */
export function moduleFiles(dir: string): { name: string; file: string }[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => /^[a-z0-9][\w-]*\.ts$/i.test(f) && !f.endsWith('.d.ts') && !f.includes('.test.'))
    .sort()
    .map((f) => ({ name: f.replace(/\.ts$/, ''), file: join(dir, f) }))
}
