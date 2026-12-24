/**
 * The language switch, loaded by `setLocale` on first use. With the client router it navigates
 * (the router swaps the page); without, it fetches the page in the new locale, loads its islands'
 * catalogs, then swaps it in with the router's morph, in one frame: the old page stays whole
 * until then.
 */

import { NAV_HEADER, NAV_SHOW_AFTER } from '#config/defaults-navigation'
import { NAVIGATION_KEY, SWAP_KEY } from '#config/keys'
import { dropPrefetched } from '#config/prefetched'
import { leave } from '#dom/leave'
import { mergeHead, morph, ready } from '#dom/morph'
import { parsePage } from '#dom/trusted'
import { readersPage } from './files.ts'
import type { I18nConfig, SwapHooks } from './index.ts'
import { type LinkOptions, pageAddress, routeSpelling, splitPrefix } from './link.ts'

declare const __FYRQO_I18N_PATHS__: boolean
/** A page has one address for all its languages (`query` and `none` routing). */
declare const __FYRQO_I18N_ONE_ADDRESS__: boolean

/** `setLocale(code)`, from `current`: the same page in `code`. `named`: its address has to say the language. */
export async function switchLocale(
  links: I18nConfig & LinkOptions,
  code: string,
  current: string,
  named: boolean,
): Promise<void> {
  const { pathname, search, hash, href } = location
  let path = links.routing.startsWith('prefix') ? splitPrefix(links, pathname)[1] : pathname
  if (typeof __FYRQO_I18N_PATHS__ === 'undefined' || __FYRQO_I18N_PATHS__)
    path = routeSpelling(links, path, current, true)
  const url = pageAddress(links, path, search + hash, code, current, location.protocol, named)
  const to = new URL(url, href)
  if (links.switch === 'reload' || to.origin !== location.origin) return leave(to.href)
  const go = (globalThis as Record<symbol, { go?: (u: string, o: object) => Promise<void> }>)[
    NAVIGATION_KEY
  ]?.go
  if (!go) return swap(url)
  // One address for all languages (`none` routing): the page again, with no entry of its own in history. The pages
  // fetched ahead are in the language that is left.
  dropPrefetched()
  return go(url, { type: 'code', replace: to.href === href })
}

/** Asks for the page at `url`: there is no `html` when something else came. */
async function load(url: string): Promise<{ res: Response; html?: string }> {
  const res = await fetch(url, {
    headers: { accept: 'text/html', [NAV_HEADER]: '1' },
    credentials: 'same-origin',
  })
  const page = res.ok && (res.headers.get('content-type') ?? '').includes('text/html')
  return page ? { res, html: await res.text() } : { res }
}

/** Swaps the current page for `url`'s (the same page in another locale). */
export async function swap(url: string): Promise<void> {
  const root = document.documentElement
  const busy = setTimeout(() => (root.dataset.nav = 'loading'), NAV_SHOW_AFTER)
  try {
    const { res, html } = await load(url)
    if (html === undefined) return leave(new URL(url, location.href).href)
    const next = parsePage(html)
    const final = new URL(res.url || url, location.href)
    // Fetch omits the fragment from response.url.
    final.hash ||= new URL(url, location.href).hash
    let { headers } = res
    if (typeof __FYRQO_I18N_ONE_ADDRESS__ === 'undefined' || __FYRQO_I18N_ONE_ADDRESS__)
      headers = (await readersPage(next, final, load)) ?? headers
    if (!ready(next, headers)) return leave(final.href)
    const hooks = (globalThis as Record<symbol, SwapHooks | undefined>)[SWAP_KEY]
    await hooks?.prepare(next, final)
    const run = (): void => {
      mergeHead(next)
      for (const a of ['lang', 'dir']) {
        const v = next.documentElement.getAttribute(a)
        if (v === null) root.removeAttribute(a)
        else root.setAttribute(a, v)
      }
      morph(document.body, next.body)
      hooks?.apply(next)
    }
    const doc = document as Document & {
      startViewTransition?: (fn: () => void) => { updateCallbackDone: Promise<void> }
    }
    try {
      if (doc.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches)
        await doc.startViewTransition(run).updateCallbackDone
      else run()
    } catch {
      // Half of the page is there: the browser loads all of it.
      return leave(final.href)
    }
    if (final.href === location.href) return
    history.pushState(null, '', final.href)
    // Back to the page in the old locale: load it (there is no router to swap it in).
    addEventListener('popstate', () => location.reload(), { once: true })
  } finally {
    clearTimeout(busy)
    delete root.dataset.nav
  }
}
