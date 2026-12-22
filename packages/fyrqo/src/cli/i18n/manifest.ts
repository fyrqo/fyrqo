import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { writeIfChanged } from '#config/fs'
import { localeManifest, workerSource } from '#i18n/static'
import type { I18nOptions } from '#spec'

/** The same data the server uses, without any translations, credentials, file paths or embedded code. */
export function writeLocaleManifest(
  workDir: string,
  options: I18nOptions | undefined,
  routes: readonly string[],
  edge: boolean,
) {
  const dir = join(workDir, 'i18n')
  const file = join(dir, 'manifest.json')
  const entry = join(dir, 'worker.ts')
  if (!options || !edge) rmSync(entry, { force: true })
  if (!options) {
    rmSync(file, { force: true })
    return
  }
  const manifest = localeManifest(options, routes)
  mkdirSync(dir, { recursive: true })
  writeIfChanged(file, JSON.stringify(manifest, null, 2) + '\n')
  if (edge) writeIfChanged(entry, workerSource(manifest, 'fyrqo/server'))
}
