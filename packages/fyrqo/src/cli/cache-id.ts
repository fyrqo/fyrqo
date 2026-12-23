import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AppOptions, ClientManifest } from '#server'
import type { ResolvedConfig } from './config.ts'
import { CRATE_VERSION } from './crate-version.ts'
import { crateFiles } from './crates.ts'

/**
 * The build that copies in `app.cache.store` belong to (`ClientManifest.cacheId`). It is made of what renders a page:
 * the same app built twice keeps its copies, and any other build starts with none.
 */
export function cacheId(
  config: ResolvedConfig,
  serverDir: string,
  manifest: ClientManifest,
  options: AppOptions,
): string {
  const files = [join(serverDir, 'app.js'), ...crateFiles(config.root, config.backend.crate)]
  const parts = [
    CRATE_VERSION,
    JSON.stringify(manifest),
    JSON.stringify(options),
    ...files.map((f) => readFileSync(f, 'utf8')),
  ]
  return Bun.hash(parts.join('\0')).toString(36)
}
