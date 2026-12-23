import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { type AdapterContext, bundle } from '#adapters/utils'
import { VERCEL_ISR_RUNTIME } from '#config/defaults-hosts'
import type { I18nOptions } from '#spec'
import type { VercelAdapterOptions } from './index.ts'

interface Prerender {
  name: string
  url: string
  expiration: number
}

/** Reject mistakes before removing the last good build or creating function paths. */
export async function checkPrerenders(
  ctx: AdapterContext,
  isr: VercelAdapterOptions['isr'],
): Promise<Prerender[]> {
  if (!isr) return []
  const { options }: { options?: { i18n?: I18nOptions } } = await import(ctx.serverEntry)
  if (options?.i18n?.routing === 'domain' && Object.keys(isr.pages).length > 0)
    throw new Error(
      "[fyrqo] vercel.isr keeps one copy of a page for all domains, so with `i18n.routing: 'domain'` each of them would show the language of isr.origin. Leave these pages out of isr.pages: with `revalidate`, the regular function keeps a copy for each language.",
    )
  if (isr.runtime !== undefined && !/^nodejs\d+\.x$/.test(isr.runtime))
    throw new Error('[fyrqo] vercel.isr.runtime must be a Vercel Node version.')
  const origin = new URL(isr.origin)
  if (origin.protocol !== 'https:' || origin.origin !== isr.origin)
    throw new Error('[fyrqo] vercel.isr.origin must be an HTTPS origin without a path.')
  const eligible = new Set(ctx.pagePaths)
  const paths = new Set(ctx.prerendered)
  const seen = new Set<string>()
  const entries: Prerender[] = []
  for (const [path, expiration] of Object.entries(isr.pages)) {
    if (!Number.isSafeInteger(expiration) || expiration <= 0)
      throw new Error(
        `[fyrqo] vercel.isr.pages[${path}] must be a positive whole number of seconds.`,
      )
    const name = path === '/' ? 'index' : path.slice(1)
    if (
      !/^\/(?:[\w-]+(?:\/[\w-]+)*)?$/.test(path) ||
      name === 'render' ||
      path === '/index' ||
      seen.has(name.toLowerCase()) ||
      !eligible.has(path) ||
      paths.has(path) ||
      (path !== '/' && existsSync(join(ctx.clientDir, name))) ||
      existsSync(join(ctx.clientDir, name + '.html'))
    )
      throw new Error(
        `[fyrqo] vercel.isr needs a unique fixed public page without an action, endpoint, static output or reserved path: ${path}`,
      )
    seen.add(name.toLowerCase())
    const slash = path !== '/' && ctx.trailingSlash === 'always' ? '/' : ''
    entries.push({ name, url: origin.origin + path + slash, expiration })
  }
  return entries
}

/** The function's entry: the app behind `isrFunction`, for the canonical URLs of the pages. */
const entry = (entries: Prerender[]): string =>
  `import { handler } from __SERVER_ENTRY__
import { isrFunction } from ${JSON.stringify(join(import.meta.dir, 'isr.ts'))}

export default isrFunction(handler, ${JSON.stringify(Object.fromEntries(entries.map(({ name, url }) => [`/${name}`, url])))})
`

/** One Node function shared across the public pages, with independent CDN regeneration windows. */
export async function writePrerenders(
  ctx: AdapterContext,
  output: string,
  entries: Prerender[],
  runtime: string = VERCEL_ISR_RUNTIME,
) {
  let first: string | undefined
  for (const { name, expiration } of entries) {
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
        allowQuery: [],
        passQuery: false,
        allowHeader: [],
      }),
    )
  }
}
