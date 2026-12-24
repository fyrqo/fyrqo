import { copyFileSync, linkSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import type { BuildArtifact, BunPlugin } from 'bun'
import { ISLAND_LIFECYCLE } from '#config/defaults'
import { BUILD_KEY } from '#config/keys'
import type { ClientManifest } from '#server'
import type { ResolvedConfig } from './config.ts'

const here = import.meta.dir
/**
 * The island loader with the app's timing (`app.islands`): the loader reads its three values from the defaults,
 * and here that import resolves to the defaults with the app's values over them. The values are written into the
 * loader as literals, so an option costs no bytes and no lookup in the browser.
 */
function loaderTiming(islands: NonNullable<ResolvedConfig['app']['islands']>): BunPlugin {
  const defaults = Bun.resolveSync('#config/defaults', here)
  const values = {
    ISLAND_VISIBLE_MARGIN: islands.visibleMargin,
    ISLAND_IDLE_TIMEOUT: islands.idleTimeout,
    ISLAND_IDLE_FALLBACK: islands.idleFallback,
  }
  const set = Object.entries(values).filter(([, value]) => value !== undefined)
  return {
    name: 'fyrqo:loader-timing',
    setup(build) {
      if (set.length === 0) return
      build.onResolve({ filter: /^#config\/defaults$/ }, () => ({
        path: 'loader-timing',
        namespace: 'fyrqo',
      }))
      // A module's own export wins over the same name from `export *`.
      build.onLoad({ filter: /^loader-timing$/, namespace: 'fyrqo' }, () => ({
        contents: [
          `export * from ${JSON.stringify(defaults)}`,
          ...set.map(([name, value]) => `export const ${name} = ${JSON.stringify(value)}`),
        ].join('\n'),
        loader: 'js',
      }))
    },
  }
}

export async function islandLoader(config: ResolvedConfig, router: boolean): Promise<string> {
  const loaderBuild = await Bun.build({
    entrypoints: [Bun.resolveSync(router ? '#dom/loader-router' : '#dom/loader', here)],
    target: 'browser',
    format: 'esm',
    minify: true,
    plugins: [loaderTiming(config.app.islands ?? {})],
    define: {
      __FYRQO_ISLAND_LIFECYCLE__: String(config.app.islands?.lifecycle ?? ISLAND_LIFECYCLE),
    },
    throw: false,
  })
  if (!loaderBuild.success)
    throw new Error(`Loader build failed: ${loaderBuild.logs.map((m) => m.message).join('\n')}`)
  return (await loaderBuild.outputs[0]?.text())?.trim() ?? ''
}

/**
 * The line before the loader of an app whose browser code has `resource`: the number of that code, by the names of the
 * islands' files. The copies that `resource` saves are for that code only. In a file, the number would give the file a
 * new name with every build.
 */
export const buildNumber = (islands: Readonly<Record<string, string>>): string =>
  `self[Symbol.for("${BUILD_KEY.description}")]=${Bun.hash.crc32(JSON.stringify(islands))};`

/** Moves the browser build's source maps out of what is served (`sourcemap: 'hidden'`), keeping their paths. */
export function hideMaps(outputs: readonly BuildArtifact[], from: string, to: string): void {
  for (const { path } of outputs) {
    if (!path.endsWith('.map')) continue
    const target = join(to, relative(from, path))
    mkdirSync(dirname(target), { recursive: true })
    renameSync(path, target)
  }
}

/** `sha384-…` of every JS and CSS file under `clientDir`, by URL, and the import map that checks modules. */
export function integrityOf(
  clientDir: string,
  assetsPrefix: string,
): Pick<ClientManifest, 'integrity' | 'importMap'> {
  const integrity: Record<string, string> = {}
  const files = [...new Bun.Glob('**/*.{js,css}').scanSync({ cwd: clientDir })].sort()
  for (const file of files) {
    const url = `/${file.split('\\').join('/')}`
    if (!url.startsWith(assetsPrefix)) continue
    const digest = new Bun.CryptoHasher('sha384')
      .update(readFileSync(join(clientDir, file)))
      .digest('base64')
    integrity[url] = `sha384-${digest}`
  }
  const modules = Object.fromEntries(
    Object.entries(integrity).filter(([url]) => url.endsWith('.js')),
  )
  return { integrity, importMap: JSON.stringify({ integrity: modules }) }
}

/** Immutable outputs can share storage unless a plugin can later overwrite them. */
export function reuseFiles(files: string[], from: string, to: string, shared: boolean): void {
  const created = new Set<string>()
  for (const file of files) {
    const source = join(from, file)
    const target = join(to, file)
    const dir = dirname(target)
    if (!created.has(dir)) {
      mkdirSync(dir, { recursive: true })
      created.add(dir)
    }
    if (shared) {
      try {
        linkSync(source, target)
        continue
      } catch {
        // Some volumes and network shares do not support hard links.
      }
    }
    copyFileSync(source, target)
  }
}
