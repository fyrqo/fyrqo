import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { type AdapterContext, bundle } from '#adapters/utils'
import { VERCEL_ISR_RUNTIME } from '#config/defaults-hosts'
import { staticPages } from '#i18n/resolve'
import type { AppOptions } from '#spec'
import type { VercelAdapterOptions } from './index.ts'

/** An address that can be the name of a function. */
const NAME = /^\/(?:[\w-]+(?:\/[\w-]+)*)?$/

interface Prerender {
  name: string
  url: string
  expiration: number
  /** The parameters that make a copy of their own (`revalidate.query` of the page). */
  query: readonly string[]
}

/**
 * The addresses of a page, one for each language. Vercel keeps one copy of an address for everybody, so an address in
 * several languages has none.
 */
function addressesOf(path: string, i18n: AppOptions['i18n']): string[] {
  if (!i18n) return [path]
  const pages = staticPages(i18n, path)
  if (pages.length > 1 && !i18n.routing.startsWith('prefix'))
    throw new Error(
      `[fyrqo] vercel.isr.pages[${path}]: with \`i18n.routing: '${i18n.routing}'\`, one address has several languages, and Vercel would keep one of them for all readers. Use \`export const revalidate\` in the page.`,
    )
  return i18n.routing.startsWith('prefix') ? pages.map((page) => page.url) : [path]
}

/** Reject mistakes before removing the last good build or creating function paths. */
export async function checkPrerenders(
  ctx: AdapterContext,
  isr: VercelAdapterOptions['isr'],
): Promise<Prerender[]> {
  if (!isr) return []
  if (isr.runtime !== undefined && !/^nodejs\d+\.x$/.test(isr.runtime))
    throw new Error('[fyrqo] vercel.isr.runtime must be a Vercel Node version.')
  const origin = new URL(isr.origin)
  if (origin.protocol !== 'https:' || origin.origin !== isr.origin)
    throw new Error('[fyrqo] vercel.isr.origin must be an HTTPS origin without a path.')
  const eligible = new Set(ctx.pagePaths)
  const paths = new Set(ctx.prerendered)
  const seen = new Set<string>()
  const { options }: { options?: AppOptions } = await import(ctx.serverEntry)
  const entries: Prerender[] = []
  for (const [page, expiration] of Object.entries(isr.pages)) {
    if (!Number.isSafeInteger(expiration) || expiration <= 0)
      throw new Error(
        `[fyrqo] vercel.isr.pages[${page}] must be a positive whole number of seconds.`,
      )
    for (const path of eligible.has(page) ? addressesOf(page, options?.i18n) : [page]) {
      const name = path === '/' ? 'index' : path.slice(1)
      if (path !== page && !NAME.test(path)) {
        ctx.log(
          `vercel: isr.pages: ${path} (${page}) is rendered for each request: Vercel's functions have simple names`,
        )
        continue
      }
      if (
        !NAME.test(path) ||
        name === 'render' ||
        path === '/index' ||
        seen.has(name.toLowerCase()) ||
        !eligible.has(page) ||
        paths.has(path) ||
        (path !== '/' && existsSync(join(ctx.clientDir, name))) ||
        existsSync(join(ctx.clientDir, name + '.html'))
      )
        throw new Error(
          `[fyrqo] vercel.isr needs a unique fixed public page without an action, endpoint, static output or reserved path: ${path}`,
        )
      seen.add(name.toLowerCase())
      const slash = path !== '/' && ctx.trailingSlash === 'always' ? '/' : ''
      const query = ctx.pageQueries?.[page] ?? []
      entries.push({ name, url: origin.origin + path + slash, expiration, query })
    }
  }
  return entries
}

/** A field of each page by its function's path, as code. */
const byPath = (entries: Prerender[], key: 'url' | 'query'): string =>
  JSON.stringify(Object.fromEntries(entries.map((entry) => [`/${entry.name}`, entry[key]])))

/** The function's entry: the app behind `isrFunction`, for the canonical URLs of the pages. */
const entry = (entries: Prerender[]): string =>
  `import { handler } from __SERVER_ENTRY__
import { isrFunction } from ${JSON.stringify(join(import.meta.dir, 'isr.ts'))}

export default isrFunction(handler, ${byPath(entries, 'url')}, ${byPath(entries, 'query')})
`

/** One Node function shared across the public pages, with independent CDN regeneration windows. */
export async function writePrerenders(
  ctx: AdapterContext,
  output: string,
  entries: Prerender[],
  runtime: string = VERCEL_ISR_RUNTIME,
) {
  let first: string | undefined
  for (const { name, expiration, query } of entries) {
    const base = join(output, 'functions', name)
    const fn = base + '.func'
    mkdirSync(dirname(fn), { recursive: true })
    if (!first) {
      first = fn
      mkdirSync(fn)
      await bundle(ctx, entry(entries), fn, 'index.mjs', 'node')
      writeFileSync(
        join(fn, '.vc-config.json'),
        JSON.stringify({
          runtime,
          handler: 'index.mjs',
          launcherType: 'Nodejs',
          shouldAddHelpers: false,
        }),
      )
    } else symlinkSync(relative(dirname(fn), first), fn, 'dir')
    writeFileSync(
      base + '.prerender-config.json',
      JSON.stringify({
        expiration,
        allowQuery: query,
        passQuery: query.length > 0,
        allowHeader: [],
      }),
    )
  }
}
