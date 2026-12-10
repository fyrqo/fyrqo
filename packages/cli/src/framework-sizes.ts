/**
 * Fyrqo's own client bundles, measured as shipped (minified, brotli), with their budgets.
 * One measurement for everyone: the repo's size check (CI fails over budget) and the website's
 * numbers both call this, resolving the packages by name, so it works from the repo and from npm.
 *
 *   runtime:     everything @fyrqo/core + @fyrqo/dom export (re-exported, so nothing is shaken)
 *   loader:      the island loader inlined into pages that have islands
 *   store:       defineStore/useStore with persistence + sync, on top of the runtime (core excluded)
 *   store-full:  every @fyrqo/store export (drivers, persisted, searchParam, resource)
 *   router:      the opt-in client router (navigation: 'client'); core excluded
 *   stream-swap: the inline script streamed pages start with
 *   image:       `<Image>` in an island (fyrqo/image), compiled for the browser; core and dom excluded
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { fyrqoPlugin } from '@fyrqo/compiler'

/** Brotli bytes each bundle may weigh. */
export const BUDGETS = {
  // 3.1 KB since custom elements take objects as properties (0.1.3); 3.6 KB since islands hydrate
  // (adopt the server HTML) instead of rendering again (0.3.1): +0.5 KB.
  runtime: 3.6 * 1024,
  loader: 1 * 1024,
  store: 1.75 * 1024,
  'store-full': 2 * 1024,
  router: 4.25 * 1024,
  'stream-swap': 0.25 * 1024,
  // Only islands that render `<Image>` load it (RFC 0005): the markup rules and the loader URLs.
  image: 1.5 * 1024,
}

export interface Size {
  name: keyof typeof BUDGETS
  min: number
  gzip: number
  brotli: number
  budget: number
}

const at = (specifier: string): string => Bun.resolveSync(specifier, import.meta.dir)

function size(name: keyof typeof BUDGETS, bytes: Uint8Array): Size {
  return {
    name,
    min: bytes.byteLength,
    gzip: gzipSync(bytes).byteLength,
    brotli: brotliCompressSync(bytes).byteLength,
    budget: BUDGETS[name],
  }
}

/** Builds and measures every client bundle. */
export async function measureSizes(): Promise<Size[]> {
  const tmp = mkdtempSync(join(tmpdir(), 'fyrqo-size-'))
  const measure = async (
    name: keyof typeof BUDGETS,
    code: string,
    external: string[] = [],
    file?: string,
  ): Promise<Size> => {
    // A side-effect-only module is measured as the entry itself (an import of it would be shaken).
    const entry = file ?? join(tmp, `${name}.ts`)
    if (!file) writeFileSync(entry, code)
    const result = await Bun.build({
      entrypoints: [entry],
      target: 'browser',
      minify: true,
      format: 'esm',
      external,
      // `<Image>` is TSX: compiled as the build compiles islands.
      plugins: [fyrqoPlugin({ mode: 'dom', root: tmp })],
    })
    if (!result.success) throw new Error(result.logs.map((l) => l.message).join('\n'))
    return size(name, new Uint8Array(await (result.outputs[0] as Blob).arrayBuffer()))
  }
  const q = (specifier: string) => JSON.stringify(at(specifier))
  try {
    const { SWAP_SCRIPT } = await import('@fyrqo/server/runtime')
    return [
      await measure(
        'runtime',
        `export * from ${q('@fyrqo/core')}\nexport * from ${q('@fyrqo/dom')}`,
      ),
      await measure('loader', `import ${q('@fyrqo/dom/loader')}`),
      await measure('store', `export { defineStore, useStore } from ${q('@fyrqo/store')}`, [
        '@fyrqo/core',
      ]),
      await measure('store-full', `export * from ${q('@fyrqo/store')}`, ['@fyrqo/core']),
      await measure('router', '', ['@fyrqo/core'], at('@fyrqo/dom/router')),
      size('stream-swap', new TextEncoder().encode(SWAP_SCRIPT)),
      await measure('image', `export { Image } from ${q('@fyrqo/image')}`, [
        '@fyrqo/core',
        '@fyrqo/dom',
      ]),
    ]
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
