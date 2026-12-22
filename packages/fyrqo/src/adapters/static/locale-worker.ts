import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkOutputFiles } from '#adapters/utils'
import { renderPath } from '#adapters/utils/paths'
import type { TrailingSlash } from '#config/paths'
import { neutralPath } from '#i18n/resolve'
import { localeManifest, workerSource } from '#i18n/static'
import type { I18nOptions } from '#spec'

/** Pages advanced mode accepts at most 100 rules of 100 characters. Never broaden the requested scope. */
export async function writeLocaleWorker(
  dir: string,
  options: I18nOptions,
  paths: readonly string[],
  slashes?: TrailingSlash,
): Promise<void> {
  const include = [
    ...new Set(
      paths
        .filter((path) => neutralPath(options, path))
        .flatMap((path) =>
          slashes === 'ignore' && path !== '/' ? [path, path + '/'] : [renderPath(path, slashes)],
        ),
    ),
  ].sort()
  if (!include.length) throw new Error('static: localeWorker has no eligible prerendered pages')
  if (
    include.length > 100 ||
    include.some((p) => p.length > 100 || !p.startsWith('/') || /[*?#]/.test(p))
  )
    throw new Error(
      'static: localeWorker needs at most 100 concrete paths of at most 100 characters. Narrow neutralPaths or use a custom edge handler.',
    )
  checkOutputFiles(
    ['_worker.js', '_routes.json'].map((file) => ({ file, owner: 'localeWorker' })),
    dir,
  )
  const entry = join(import.meta.dir, 'locale-entry.ts')
  const runtime = fileURLToPath(import.meta.resolve('#i18n/resolve'))
  const result = await Bun.build({
    entrypoints: [entry],
    files: { [entry]: workerSource(localeManifest(options, include), runtime) },
    target: 'browser',
    format: 'esm',
    minify: true,
  })
  const [worker] = result.outputs
  if (!result.success || !worker || result.outputs.length !== 1)
    throw new AggregateError(result.logs, 'Could not bundle the locale Worker')
  await Bun.write(join(dir, '_worker.js'), worker)
  writeFileSync(
    join(dir, '_routes.json'),
    JSON.stringify({ version: 1, include, exclude: [] }) + '\n',
  )
}
