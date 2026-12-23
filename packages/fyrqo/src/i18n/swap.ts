/**
 * The language switch, loaded by `setLocale` on first use. With the client router it navigates
 * (the router swaps the page); without, it fetches the page in the new locale, loads its islands'
 * catalogs, then swaps it in with the router's morph, in one frame: the old page stays whole
 * until then.
 */

import { NAV_HEADER, NAV_SHOW_AFTER } from '#config/defaults-navigation'
import { NAVIGATION_KEY, SWAP_KEY } from '#config/keys'
import { mergeHead, morph } from '#dom/morph'
import { trustedHTML } from '#dom/trusted'
import type { I18nConfig, SwapHooks } from './index.ts'
import { type LinkOptions, localizeHref, routeSpelling, splitPrefix } from './link.ts'

declare const __FYRQO_I18N_PATHS__: boolean

/** `setLocale(code)`, from `current`: the same page in `code`. */
export async function switchLocale(
  config: I18nConfig,
  links: LinkOptions,
  code: string,
  current: string,
): Promise<void> {
  const { pathname, search, hash, href } = location
  let path = config.routing.startsWith('prefix') ? splitPrefix(links, pathname)[1] : pathname
  if (typeof __FYRQO_I18N_PATHS__ === 'undefined' || __FYRQO_I18N_PATHS__)
    path = routeSpelling(links, path, current, true)
  const url = localizeHref(links, path + search + hash, code, current, location.protocol)
  const to = new URL(url, href)
  // One address for all languages (`none` routing): the page again, with no entry of its own in history.
  const same = to.href === href
  if (config.switch === 'reload' || to.origin !== location.origin)
    // The address that is open would only scroll to its fragment.
    return same && hash ? location.reload() : location.assign(url)
  const go = (globalThis as Record<symbol, { go?: (u: string, o: object) => Promise<void> }>)[
    NAVIGATION_KEY
  ]?.go
  if (go) return go(url, { type: 'code', replace: same })
  return swap(url)
}

/** Swaps the current page for `url`'s (the same page in another locale). */
export async function swap(url: string): Promise<void> {
  const root = document.documentElement
  const busy = setTimeout(() => (root.dataset.nav = 'loading'), NAV_SHOW_AFTER)
  try {
    const res = await fetch(url, {
      headers: { accept: 'text/html', [NAV_HEADER]: '1' },
      credentials: 'same-origin',
    })
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('text/html'))
      return location.assign(url)
    const next = new DOMParser().parseFromString(trustedHTML(await res.text()), 'text/html')
    const final = new URL(res.url || url, location.href)
    // Fetch omits the fragment from response.url.
    final.hash ||= new URL(url, location.href).hash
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
    if (doc.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches)
      await doc.startViewTransition(run).updateCallbackDone
    else run()
    if (final.href === location.href) return
    history.pushState(null, '', final.href)
    // Back to the page in the old locale: load it (there is no router to swap it in).
    addEventListener('popstate', () => location.reload(), { once: true })
  } finally {
    clearTimeout(busy)
    delete root.dataset.nav
  }
}
