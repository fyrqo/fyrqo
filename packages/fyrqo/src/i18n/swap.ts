/**
 * The language switch, loaded by `setLocale` on first use. With the client router it navigates
 * (the router swaps the page); without, it fetches the page in the new locale, loads its islands'
 * catalogs, then swaps it in with the router's morph, in one frame: the old page stays whole
 * until then.
 */

import { NAV_HEADER } from '#config/defaults'
import { NAVIGATION_KEY, SWAP_KEY } from '#config/keys'
import { mergeHead, morph } from '#dom/morph'
import { trustedHTML } from '#dom/trusted'
import type { I18nConfig, SwapHooks } from './index.ts'
import { type LinkOptions, localizeHref, splitPrefix } from './link.ts'

/** `setLocale(code)`, from `current`: the cookie, then the same page in `code`. */
export async function switchLocale(
  config: I18nConfig,
  links: LinkOptions,
  code: string,
  current: string,
): Promise<void> {
  const c = config.cookie
  if (c && config.detect.includes('cookie'))
    // biome-ignore lint/suspicious/noDocumentCookie: one small functional cookie, read by the server
    document.cookie = `${c.name}=${encodeURIComponent(code)};path=/;max-age=${c.maxAge};samesite=lax`
  const { pathname, search, hash, href } = location
  const path = config.routing.startsWith('prefix') ? splitPrefix(links, pathname)[1] : pathname
  const url = localizeHref(links, path + search + hash, code, current, location.protocol)
  if (config.switch === 'reload' || new URL(url, href).origin !== location.origin)
    return location.assign(url)
  const go = (globalThis as Record<symbol, { go?: (u: string, o: object) => Promise<void> }>)[
    NAVIGATION_KEY
  ]?.go
  if (go) return go(url, { type: 'code', replace: url === href })
  return swap(url)
}

/** Swaps the current page for `url`'s (the same page in another locale). */
export async function swap(url: string): Promise<void> {
  const root = document.documentElement
  const busy = setTimeout(() => (root.dataset.nav = 'loading'), 120)
  try {
    const res = await fetch(url, {
      headers: { accept: 'text/html', [NAV_HEADER]: '1' },
      credentials: 'same-origin',
    })
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('text/html'))
      return location.assign(url)
    const next = new DOMParser().parseFromString(trustedHTML(await res.text()), 'text/html')
    const hooks = (globalThis as Record<symbol, SwapHooks | undefined>)[SWAP_KEY]
    await hooks?.prepare(next)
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
    const final = res.url || url
    if (final !== location.href) history.pushState(null, '', final)
    // Back to the page in the old locale: load it (there is no router to swap it in).
    addEventListener('popstate', () => location.reload(), { once: true })
  } finally {
    clearTimeout(busy)
    delete root.dataset.nav
  }
}
