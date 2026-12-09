import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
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

/** Options for the `_headers` file static hosts read (Cloudflare Pages and Workers assets, Netlify). */
export interface HeaderOptions {
  /**
   * Adds `no-transform` to the pages' `Cache-Control`, so Cloudflare injects nothing into them (its Web Analytics
   * beacon, for one). Cloudflare then also leaves them uncompressed: turn the beacon off in its dashboard instead when
   * you can. Build files (`/_fyrqo/*`) are never marked, so they stay compressed. Off by default.
   */
  noTransform?: boolean
}

/** `Cache-Control` of pages: always checked with the host (`max-age=0`), as the hosts send them by default. */
export const PAGE_CACHE_CONTROL = 'public, max-age=0, must-revalidate'
/** `Cache-Control` of hashed build files (`/_fyrqo/*`): kept for good. */
export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable'

/**
 * The `_headers` file: long-lived caching for hashed build files and, with `noTransform`, `no-transform` on pages.
 * Rules apply in order and a header set by two joins their values, so the build files' rule takes back (`!`) what the
 * rule for every path set.
 */
export function headersFile(options: HeaderOptions = {}): string {
  if (!options.noTransform) return IMMUTABLE_HEADERS
  return [
    '/*',
    `  Cache-Control: ${PAGE_CACHE_CONTROL}, no-transform`,
    '/_fyrqo/*',
    '  ! Cache-Control',
    `  Cache-Control: ${IMMUTABLE_CACHE_CONTROL}`,
    '',
  ].join('\n')
}

/**
 * Writes `_headers` to `out`, keeping the rules of an app's own `_headers` (copied there from its
 * public dir): ours first, theirs after, so theirs can take back (`!`) and set what ours set.
 */
export function writeHeaders(out: string, options: HeaderOptions = {}): void {
  const file = join(out, '_headers')
  const own = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const ours = headersFile(options)
  // Built again into the same folder: the file already starts with our rules.
  const kept = own.startsWith(ours) ? own.slice(ours.length) : own && `\n${own}`
  writeFileSync(file, ours + kept)
}

/** Adds `no-transform` to a response's `Cache-Control` (for responses a server renders, not files). */
export function withNoTransform(response: Response): Response {
  const cc = response.headers.get('cache-control')
  if (cc && /(^|,)\s*no-transform\s*(,|$)/i.test(cc)) return response
  const out = new Response(response.body, response)
  out.headers.set('cache-control', cc ? `${cc}, no-transform` : 'no-transform')
  return out
}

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
