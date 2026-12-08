import { copyFileSync, existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface AdapterContext {
  root: string
  outDir: string
  clientDir: string
  serverEntry: string
  /** URL paths prerendered to HTML files in `clientDir` (`/about` → `about.html`). */
  prerendered?: string[]
  log: (message: string) => void
}

/** Writes a wrapper entry and bundles it with the server build into one file. */
/** Files `rust:` imports load next to the server bundle (see `fyrqo/src/crates.ts`). */
const RUST_FILES = ['fyrqo-addon.wasm', 'fyrqo-addon.node']

export async function bundle(
  ctx: AdapterContext,
  code: string,
  outdir: string,
  naming: string,
  target: 'node' | 'browser' | 'bun',
): Promise<void> {
  const entry = join(ctx.outDir, `.adapter-entry-${naming.replace(/\W/g, '_')}.js`)
  await Bun.write(entry, code.replaceAll('__SERVER_ENTRY__', JSON.stringify(ctx.serverEntry)))
  try {
    // Throws (with the build logs) when bundling fails.
    await Bun.build({
      entrypoints: [entry],
      outdir,
      naming,
      target,
      format: 'esm',
      minify: true,
      // `rust:` imports: the Wasm module / Node-API addon stays a file next to the bundle.
      external: ['*.wasm', '*.node'],
    })
    for (const f of RUST_FILES) {
      const from = join(dirname(ctx.serverEntry), f)
      if (existsSync(from)) copyFileSync(from, join(outdir, f))
    }
  } finally {
    await Bun.file(entry).delete()
  }
}

export const IMMUTABLE_HEADERS = '/_fyrqo/*\n  Cache-Control: public, max-age=31536000, immutable\n'

/**
 * Path rules for static files in `dir`, e.g. `/favicon.svg`, `/images/*`, plus prerendered
 * pages by their URL (`/about`, not `/about.html`).
 */
export function staticPathRules(dir: string, limit = 90, prerendered: string[] = []): string[] {
  const pages = new Set(prerendered)
  const rules = ['/_fyrqo/*', ...prerendered]
  const walk = (folder: string, prefix: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue
      const url = `${prefix}/${entry.name}`
      if (entry.isDirectory()) {
        // A folder holding prerendered pages also holds URLs the server renders: list its
        // files one by one instead of handing the whole folder to the CDN.
        if (prerendered.some((p) => p.startsWith(`${url}/`))) walk(join(folder, entry.name), url)
        else rules.push(`${url}/*`)
      } else if (
        !(entry.name.endsWith('.html') && pages.has(url === '/index.html' ? '/' : url.slice(0, -5)))
      ) {
        rules.push(url)
      }
    }
  }
  walk(dir, '')
  return [...new Set(rules)].slice(0, limit)
}
