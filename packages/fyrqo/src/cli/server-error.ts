/** Errors of the app's server code as it loads: their message names the module, not only a place in the bundle. */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { BuildConfig } from 'bun'
import { display, importReaches, importsOf } from './boundary.ts'
import { installed } from './dev-packages.ts'
import { originalLocations } from './dev-stack.ts'
import { BROWSER_GLOBAL } from './element-imports.ts'

/** The first frame of a stack that is in a script: the script, and the place in it. */
const FRAME = /(?:file:\/\/)?(\/[^\s():]+\.[cm]?js)(?:\?[^\s():]*)?:(\d+:\d+)/

/** The imports that lead to the module `error` comes from, and the place in it. */
async function wayTo(error: Error, config: BuildConfig, root: string): Promise<string | undefined> {
  const [, script, place] = FRAME.exec(error.stack ?? '') ?? []
  if (!script || !place) return undefined
  const original = (): string | null | undefined =>
    originalLocations(readFileSync(script, 'utf8'), [place])[0]
  // The dev server runs packages as they are installed, and has source maps for the rest.
  const known = installed.test(script) ? `${script}:${place}` : original()
  // The same bundle again, whole and with a source map: a production build has none in the script.
  const { metafile } = await Bun.build({ ...config, sourcemap: 'inline' })
  const [, source, at] = /^(.+?):(\d+:\d+)$/.exec(known ?? original() ?? '') ?? []
  if (!source || !at) return undefined
  const file = [dirname(script), process.cwd()].map((dir) => resolve(dir, source)).find(existsSync)
  if (!file) return undefined
  const [reach] = metafile
    ? importReaches(metafile, importsOf(metafile, resolve(config.entrypoints[0] ?? '')), {
        root,
        why: (found) => (found === file ? '' : undefined),
      })
    : []
  return `${(reach?.chain ?? [display(root, file)]).join(' → ')}:${at}`
}

/**
 * Runs `load`, which evaluates the server bundle that `config` made. When code fails there (it does not throw an
 * error of its own), the error gets the way to its module, and what to do about one that needs a browser.
 */
export async function loadServer<T>(
  load: () => Promise<T>,
  config: BuildConfig,
  root: string,
): Promise<T> {
  try {
    return await load()
  } catch (error) {
    if (!(error instanceof ReferenceError || error instanceof TypeError)) throw error
    const way = await wayTo(error, config, root).catch(() => undefined)
    const [missing = ''] = /^\w+/.exec(error.message) ?? []
    const hint = BROWSER_GLOBAL.test(missing)
      ? "\n  This module needs a browser, and islands are rendered on the server too. Load it in `onMount(() => void import('…'))`. For a custom element you can name its tag in `elements` (fyrqo.config.ts) instead."
      : ''
    if (way) error.message += `\n    ${way}${hint}`
    throw error
  }
}
