import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { CHANNEL_PREFIX } from '#config/defaults'
import { served } from '#config/paths'
import type { ResolvedConfig } from './config.ts'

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

/** The channels an app serves: the modules in its `channelsDir`, without those its route lists leave out. */
export const servedChannels = (
  config: Pick<ResolvedConfig, 'channelsDir' | 'backend'>,
): { name: string; file: string }[] =>
  moduleFiles(config.channelsDir).filter((c) =>
    served(config.backend.routes, CHANNEL_PREFIX + c.name),
  )
