/**
 * The function behind `vercelAdapter({ isr })`, for Vercel's Node launcher. Vercel stores its answer for everybody, so
 * it renders the page as a visitor nothing is known of gets it, and refuses an answer that is not for everybody.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { background } from '#adapters/utils/background'
import { CACHE_PAGE, CACHE_REVALIDATE, CACHE_STATE_HEADER } from '#config/defaults'
import { notShared } from '#config/http'
import { namedQuery } from '#server/cache'

/** Why an answer is not stored for everybody, or `undefined`. */
function refusal(page: Response): string | undefined {
  if (page.status !== 200) return `the page answered ${page.status}`
  if (!page.headers.get('content-type')?.toLowerCase().startsWith('text/html')) return 'not HTML'
  if (page.headers.has('set-cookie')) return 'it sets a cookie'
  // A copy from the app's own cache (`revalidate`) is rendered for everybody. It says `private` when a guard or a hook runs
  // for its route: this request passed that as a guest, and `isr.pages` names the page as public.
  if (page.headers.has(CACHE_STATE_HEADER)) return undefined
  const control = page.headers.get('cache-control')
  return notShared(control) ? `its Cache-Control is ${control}` : undefined
}

/**
 * A `(req, res)` function that answers `pages`: function path (`/index`, `/news`) → the page's public URL. `queries`: the
 * parameters that make a copy of their own, by function path (the page's `revalidate.query`).
 */
export function isrFunction(
  app: (request: Request, platform: unknown) => Promise<Response>,
  pages: Readonly<Record<string, string>>,
  queries: Readonly<Record<string, readonly string[]>> = {},
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const urls = new Map(Object.entries(pages))
  const counted = new Map(Object.entries(queries))
  return async (req, res) => {
    // Only the path counts, and the parameters the page names: nothing else of the caller's can change what is stored.
    const [, asked = '', search = ''] = /^([^?]*)(.*)$/s.exec(req.url ?? '') ?? []
    const path = asked.replace(/\/$/, '') || '/index'
    const url = urls.get(path)
    if (url === undefined || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.writeHead(404).end()
      return
    }
    const work = background()
    const page = await app(
      new Request(url + namedQuery(search, counted.get(path) ?? []), {
        headers: { accept: 'text/html' },
      }),
      {
        waitUntil: work.waitUntil,
      },
    )
    const why = refusal(page)
    if (why !== undefined) {
      await page.body?.cancel()
      console.error(
        `[fyrqo] vercel isr: ${path} is not stored and answers 503 (${why}). Such a page belongs to the regular handler: take it out of \`isr.pages\``,
      )
      await work.done()
      res.writeHead(503, { 'cache-control': 'no-store' }).end()
      return
    }
    for (const [name, value] of page.headers) {
      // What a page says by default (`no-cache`) or to other caches (`private`) becomes "stored for everybody, browsers ask
      // again".
      const own = name === 'cache-control' && (value === CACHE_PAGE || notShared(value))
      res.setHeader(name, own ? CACHE_REVALIDATE : value)
    }
    const body = req.method === 'HEAD' ? undefined : new Uint8Array(await page.arrayBuffer())
    if (body === undefined) await page.body?.cancel()
    // The function may be stopped once it has answered.
    await work.done()
    res.end(body)
  }
}
