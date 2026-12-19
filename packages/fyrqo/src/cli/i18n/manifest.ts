import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { writeIfChanged } from '#config/fs'
import type { LocaleManifest } from '#i18n/resolve'
import type { I18nOptions } from '#spec'

// This file is an optional entry for a Worker with an ASSETS binding. Keep it outside static assets.
const worker = (policy: LocaleManifest) => `import {localeRedirect} from 'fyrqo/server'
const redirect=localeRedirect(${JSON.stringify(policy)})
type Host = { ASSETS: { fetch(request: Request): Promise<Response> } }

export default {
  fetch(request: Request & { cf?: { country?: string } }, env: Host) {
    return redirect(request, request.cf?.country) ?? env.ASSETS.fetch(request)
  },
}
`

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
  const { catalogs: _, script: __, head: ___, ...policy } = options
  const manifest: LocaleManifest = { ...policy, routes }
  mkdirSync(dir, { recursive: true })
  writeIfChanged(file, JSON.stringify(manifest, null, 2) + '\n')
  if (edge) writeIfChanged(entry, worker(manifest))
}
