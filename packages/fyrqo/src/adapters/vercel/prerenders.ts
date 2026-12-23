import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { type AdapterContext, bundle } from '#adapters/utils'
import { CACHE_REVALIDATE, CACHE_STATE_HEADER } from '#config/defaults'
import { VERCEL_ISR_RUNTIME } from '#config/defaults-hosts'
import type { VercelAdapterOptions } from './index.ts'

interface Prerender {
  name: string
  url: string
  expiration: number
}

/** Reject mistakes before removing the last good build or creating function paths. */
export function checkPrerenders(
  ctx: AdapterContext,
  isr: VercelAdapterOptions['isr'],
): Prerender[] {
  if (!isr) return []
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

// The function can't read caller headers or query strings. Construct canonical public requests even
// for a direct invocation, and fail a regeneration if the app returns private or non-page content.
// A copy from the app's own cache (`revalidate`) is rendered for everybody. It says `private` when a hook runs for its
// route: this request passed the hook as a guest, and `isr.pages` names the page as public.
function handler(entries: Prerender[]): string {
  const pages = Object.fromEntries(entries.map(({ name, url }) => ['/' + name, url]))
  return `import { handler } from __SERVER_ENTRY__
    const pages = ${JSON.stringify(pages)}
    export default async function (req, res) {
      const path = req.url.split('?')[0].replace(/\\/$/,'') || '/index'
      if (!Object.hasOwn(pages,path) || !['HEAD','GET'].includes(req.method)) {
        res.writeHead(404).end()
        return
      }
      const page = await handler(new Request(pages[path], { headers: {accept: 'text/html'} }))
      const h = page.headers
      const own = /private|no-store|no-cache/i.test(h.get('cache-control') || '')
      const shared = h.has(${JSON.stringify(CACHE_STATE_HEADER)})
      if (page.status !== 200 || !h.get('content-type')?.toLowerCase().startsWith('text/html') ||
          h.has('set-cookie') || own && !shared) {
        await page.body?.cancel()
        res.writeHead(503, {'cache-control':'no-store'}).end()
        return
      }
      for (const [key,value] of h) res.setHeader(key,value)
      if (own) res.setHeader('cache-control', ${JSON.stringify(CACHE_REVALIDATE)})
      if (req.method === 'HEAD') {
        await page.body?.cancel()
        res.end()
      } else res.end(new Uint8Array(await page.arrayBuffer()))
    }`
}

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
      await bundle(ctx, handler(entries), fn, 'index.mjs', 'node')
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
