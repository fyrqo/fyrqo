/**
 * Client router, loaded only by apps with `navigation: 'client'`.
 *
 * Same-origin links and forms are fetched and morphed into the current page instead of loading
 * a new document: only what changed is updated, so live islands, global stores, scroll positions
 * and open menus elsewhere on the page survive. Every navigation is a real history entry, so
 * back/forward (including Android back and the iOS swipe) walk through the pages visited.
 *
 * Without JavaScript, or when anything unexpected happens (a non-HTML response, a new build,
 * a network failure), it falls back to a normal page load.
 */

import {
  NAV_CSS_TIMEOUT,
  NAV_HEADER,
  NAV_PREFETCH_MAX_BYTES,
  NAV_PREFETCH_MAX_ENTRIES,
  NAV_PREFETCH_TTL,
  NAV_SHOW_AFTER,
  NAV_STEP_TIMEOUT,
} from '#config/defaults'
import { STORES_KEY, SWAP_KEY } from '#config/keys'
import { attr, mergeHead, morph, remember, served } from './morph.ts'
import {
  closeLayers,
  historyLayer,
  type NavigateOptions,
  type Navigation,
  shared,
} from './navigation.ts'
import { trustedHTML } from './trusted.ts'

interface Config {
  /** `hover` (default), `viewport` or `none`. */
  prefetch?: 'hover' | 'viewport' | 'none'
  /** Animate swaps with View Transitions. Default true. */
  viewTransition?: boolean
  /** Milliseconds before `data-nav` is set, so fast navigations never flash a loader. */
  showAfter?: number
  prefetchTtl?: number
  /** Milliseconds to wait for the next page's new stylesheets before swapping anyway. */
  cssTimeout?: number
  /** Build id: a different one on the next page means new code, so load it fully. */
  build?: string
  /** URL of the prerendered `+loading` pages. */
  loading?: string
}

interface Loaded {
  url: string
  status: number
  type: string
  html: string
  /** The response's `Cache-Control` said `no-store`: never kept for later. */
  noStore: boolean
  /** The response itself. Its body is unread unless it was HTML. */
  res: Response
}

/** Set by `fyrqo/i18n`: the next page's catalogs load before the swap, the locale changes with it. */
interface SwapHooks {
  prepare: (next: Document) => Promise<unknown> | undefined
  apply: (next: Document) => void
}
const swapHooks = (): SwapHooks | undefined =>
  (globalThis as Record<symbol, SwapHooks | undefined>)[SWAP_KEY]

interface HistoryState {
  fyrqo?: 1
  fyrqoScroll?: [number, number]
  fyrqoLayer?: number
  /** Where the entry is in history, counted from the first one this document was given. */
  fyrqoIndex?: number
}

/** The current entry's state: ours, with whatever the page put there. */
const entry = (): HistoryState => history.state ?? {}

const root = document.documentElement
const meta = (doc: Document): Config => {
  try {
    return JSON.parse(doc.querySelector('meta[name="fyrqo-nav"]')?.getAttribute('content') ?? '{}')
  } catch {
    return {}
  }
}
const config = meta(document)
const SHOW_AFTER = config.showAfter ?? NAV_SHOW_AFTER
const PREFETCH_TTL = config.prefetchTtl ?? NAV_PREFETCH_TTL
interface Prefetched {
  page: Promise<Loaded>
  /** Bytes its HTML takes once loaded: two a character. */
  size: number
  /** Stops its request. */
  stop: AbortController
  /** Lets it go when it expires. */
  timer: ReturnType<typeof setTimeout>
}
/** Pages fetched ahead, oldest first, and the bytes they hold together. */
const prefetched = new Map<string, Prefetched>()
let prefetchedBytes = 0
let controller: AbortController | null = null
let current = new URL(location.href)
/** The index of the entry whose page is on screen: where a refused Back or Forward returns to. */
let at = entry().fyrqoIndex ?? 0
let trickle: ReturnType<typeof setInterval> | undefined
let reveal: ReturnType<typeof setTimeout> | undefined
let skeleton: ReturnType<typeof setTimeout> | undefined

const keyOf = (url: URL): string => url.pathname + url.search

/* ---------------------------------------------------------------- stylesheets */

/**
 * `css.split`: pages have stylesheets of their own. The build defines it, so an app without it ships none of the code
 * below (unused costs nothing); undefined (the router's own tests set it on `globalThis`) is off. Written out where
 * it is read: a constant holding it would be kept, and the code with it.
 */
declare const __FYRQO_CSS_SPLIT__: boolean | undefined

/**
 * The stylesheets of `doc` this page has no link to (`css.split`: the next page's own): no stylesheet, or with
 * `any` no link of any kind (a preload).
 */
const newSheets = (doc: Document, any?: boolean): HTMLLinkElement[] =>
  [...doc.head.querySelectorAll<HTMLLinkElement>('link[rel=stylesheet]')].filter(
    (want) =>
      ![...document.head.querySelectorAll<HTMLLinkElement>('link')].some(
        // As written: a parsed page's URLs may not be resolved against this one's.
        (l) => attr(l, 'href') === attr(want, 'href') && (any || l.rel === want.rel),
      ),
  )

/** Sheets loading for the next page, and the media each had: off (`not all`) until the swap. */
let loadingSheets: [HTMLLinkElement, string | null][] = []

/** The next page's sheets apply now, with the page: as they are in it, so the merge keeps them in place. */
function sheetsOn(): void {
  for (const [el, media] of loadingSheets)
    if (media === null) el.removeAttribute('media')
    else el.media = media
  loadingSheets = []
}

/**
 * Loads the next page's new stylesheets before the swap, so it never shows unstyled: each is added where it goes,
 * applying to nothing until the swap (`media="not all"`), and waited for until it loads or fails, at most
 * `cssTimeout`.
 */
function loadSheets(next: Document): Promise<unknown> | undefined {
  const wanted = newSheets(next)
  if (wanted.length === 0) return
  return Promise.race([
    Promise.all(
      wanted.map((want) => {
        const el = document.importNode(want, true)
        loadingSheets.push([el, want.getAttribute('media')])
        el.media = 'not all'
        // Listened to before it is added: a sheet in the cache may answer at once.
        const loaded = new Promise((done) => {
          el.onload = el.onerror = done
        })
        const before = want.previousElementSibling
        const at = before
          ? [...document.head.children].find((e) => e.outerHTML === before.outerHTML)
          : undefined
        if (at) at.after(el)
        else document.head.append(el)
        return loaded
      }),
    ),
    new Promise((done) => setTimeout(done, config.cssTimeout ?? NAV_CSS_TIMEOUT)),
  ])
}

/* ---------------------------------------------------------------- state */

function setProgress(value: number): void {
  const p = Math.min(1, Math.max(0, value))
  shared.progress.value = p
  root.style.setProperty('--fyrqo-nav-progress', String(p))
}

/* ---------------------------------------------------------------- +loading */

let loadingPages: { test: RegExp; html: string }[] = []
const prefixRegex = (pattern: string): RegExp => {
  const source = pattern
    .replace(/\/$/, '')
    .split('/')
    .map((seg) =>
      /^\[\.\.\.\w+\]$/.test(seg)
        ? '.*'
        : /^\[\w+\]$/.test(seg)
          ? '[^/]+'
          : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
    )
    .join('/')
  return new RegExp(`^${source}(?:/|$)`)
}
if (config.loading) {
  const url = config.loading
  const fetchLoading = (): void => {
    fetch(url)
      .then((r) => r.json() as Promise<{ pattern: string; html: string }[]>)
      .then((pages) => {
        loadingPages = pages.map((p) => ({ test: prefixRegex(p.pattern), html: p.html }))
      })
      .catch(() => {})
  }
  if ('requestIdleCallback' in window) requestIdleCallback(fetchLoading)
  else setTimeout(fetchLoading, 300)
}

/** The outlet showing a `+loading` page, and that page, if one is. */
let stashed: { outlet: Element; skeleton: Element } | null = null
const SLOT = 'fyrqo-loading'

/**
 * Shows the `+loading` page in place of the outlet's content. That content stays where it is, connected but not
 * shown (only the skeleton goes to the outlet's slot): its islands, what was typed in them and their state live
 * on until the navigation commits, and come back untouched if it fails.
 */
function showLoading(to: URL): void {
  // Only within the same section: the skeleton is designed for the layout already on screen.
  const page = loadingPages.find((p) => p.test.test(to.pathname))
  if (page && !page.test.test(current.pathname)) return
  const outlets = document.querySelectorAll('fyrqo-outlet')
  const outlet = outlets[outlets.length - 1]
  if (!page || !outlet || stashed) return
  const skeleton = document.createElement('div')
  skeleton.setAttribute('slot', SLOT)
  skeleton.style.display = 'contents'
  skeleton.innerHTML = trustedHTML(page.html)
  outlet.append(skeleton)
  stashed = { outlet, skeleton }
  slot(outlet, ` name="${SLOT}"`)
  outlet.setAttribute('data-loading', '')
}

/** What the outlet shows: its content (the default slot), or only the `+loading` page. */
function slot(outlet: Element, name = ''): void {
  const shadow = outlet.shadowRoot ?? outlet.attachShadow({ mode: 'open' })
  shadow.innerHTML = trustedHTML(`<slot${name}></slot>`)
}

/** Takes the `+loading` page away: the outlet shows its own content again. */
function restoreContent(): void {
  if (!stashed) return
  stashed.skeleton.remove()
  slot(stashed.outlet)
  stashed.outlet.removeAttribute('data-loading')
  stashed = null
}

function start(kind: 'loading' | 'submitting', to: URL): void {
  clearTimeout(reveal)
  clearTimeout(skeleton)
  clearInterval(trickle)
  shared.state.value = kind
  shared.to.value = to
  shared.error.value = null
  setProgress(0.08)
  trickle = setInterval(
    () => setProgress(shared.progress.value + (0.85 - shared.progress.value) * 0.08),
    200,
  )
  // Progress only. The page stays whole while the guards are asked: see `go`.
  reveal = setTimeout(() => {
    root.dataset.nav = kind
  }, SHOW_AFTER)
}

function finish(): void {
  restoreContent()
  clearTimeout(reveal)
  clearTimeout(skeleton)
  clearInterval(trickle)
  setProgress(1)
  shared.state.value = 'idle'
  shared.to.value = null
  delete root.dataset.nav
}

const emit = (name: string, detail: unknown): boolean =>
  document.dispatchEvent(new CustomEvent(`fyrqo:${name}`, { detail, cancelable: true }))

/* ---------------------------------------------------------------- fetch */

async function load(url: URL, init: RequestInit, signal?: AbortSignal): Promise<Loaded> {
  const headers = new Headers(init.headers)
  headers.set(NAV_HEADER, '1')
  headers.set('accept', 'text/html')
  const res = await fetch(url, {
    ...init,
    headers,
    signal: signal ?? null,
    credentials: 'same-origin',
  })
  const type = res.headers.get('content-type') ?? ''
  // Exact progress only for uncompressed bodies: otherwise the length is of the compressed bytes.
  const total = res.headers.get('content-encoding')
    ? 0
    : Number(res.headers.get('content-length')) || 0
  let html = ''
  if (type.includes('text/html') && res.body) {
    // Read as it arrives: exact progress, and streamed pages show up as soon as they're complete.
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      html += value
      if (total) setProgress(Math.max(shared.progress.value, 0.2 + (0.75 * html.length) / total))
    }
  }
  const noStore = /no-store/i.test(res.headers.get('cache-control') ?? '')
  return { url: res.url || url.href, status: res.status, type, html, noStore, res }
}

/** Lets go of a prefetched page. Unless a navigation `took` it, its request stops too: nothing waits for it. */
function drop(key: string, took?: boolean): Promise<Loaded> | undefined {
  const hit = prefetched.get(key)
  if (!hit) return
  prefetched.delete(key)
  prefetchedBytes -= hit.size
  clearTimeout(hit.timer)
  if (!took) hit.stop.abort()
  return hit.page
}

/** Keeps what is held within its limits: the oldest pages go first. */
function trim(): void {
  for (const key of prefetched.keys()) {
    if (prefetched.size <= NAV_PREFETCH_MAX_ENTRIES && prefetchedBytes <= NAV_PREFETCH_MAX_BYTES)
      break
    drop(key)
  }
}

function prefetch(url: URL): void {
  const key = keyOf(url)
  if (prefetched.has(key)) return
  const stop = new AbortController()
  const hit: Prefetched = {
    page: load(url, {}, stop.signal),
    size: 0,
    stop,
    // Expired pages go when they expire: hovering over many links doesn't keep every page until the next hover.
    timer: setTimeout(() => drop(key), PREFETCH_TTL),
  }
  prefetched.set(key, hit)
  // Once it has answered: counted by its size, or let go when it failed or is `no-store` (such a page is used only
  // by a navigation already waiting for it). Not if it went meanwhile (expired, pushed out, taken).
  const settle = (p?: Loaded): void => {
    if (prefetched.get(key) !== hit) return
    if (!p || p.noStore) drop(key)
    else {
      if (typeof __FYRQO_CSS_SPLIT__ !== 'undefined' && __FYRQO_CSS_SPLIT__) preloadSheets(p)
      prefetchedBytes += hit.size = p.html.length * 2
      trim()
    }
  }
  hit.page.then(settle, () => settle())
  trim()
}

/** Fetches ahead the stylesheets a prefetched page has and this one does not (`css.split`). */
function preloadSheets(p: Loaded): void {
  const end = p.html.indexOf('</head>')
  if (end < 0 || !p.type.includes('text/html')) return
  const head = new DOMParser().parseFromString(trustedHTML(p.html.slice(0, end)), 'text/html')
  for (const sheet of newSheets(head, true)) {
    const link = document.createElement('link')
    for (const a of sheet.attributes) link.setAttribute(a.name, a.value)
    link.rel = 'preload'
    link.as = 'style'
    document.head.append(link)
  }
}

/** A page fetched ahead for `url`, handed over to the navigation: no longer held, expired or stopped here. */
const takePrefetched = (url: URL): Promise<Loaded> | undefined => drop(keyOf(url), true)

/* ---------------------------------------------------------------- render */

function swap(next: Document): void {
  // A streamed page arrives whole here: put each finished region in place of its fallback.
  for (const t of next.querySelectorAll<HTMLTemplateElement>('template[data-fq]')) {
    next.getElementById(`fq${t.dataset.fq}`)?.replaceWith(t.content)
    t.nextElementSibling?.remove() // its `<fyrqo-swap>`
    t.remove()
  }
  // Overlays belong to the page being left. A dialog the server sent open is not one: it is part of the page,
  // and the morph decides whether it stays open.
  for (const el of document.querySelectorAll<HTMLElement>(':popover-open')) el.hidePopover()
  for (const el of document.querySelectorAll<HTMLDialogElement>('dialog[open]'))
    if (!served.get(el)) el.close()
  if (typeof __FYRQO_CSS_SPLIT__ !== 'undefined' && __FYRQO_CSS_SPLIT__) sheetsOn()
  mergeHead(next)
  // The language and its direction (`fyrqo/i18n`): a page in another locale brings both.
  for (const a of ['lang', 'dir']) {
    const v = next.documentElement.getAttribute(a)
    if (v) root.setAttribute(a, v)
    else if (a === 'dir') root.removeAttribute(a)
  }
  // The `+loading` page was a placeholder: the page under it is morphed into the new one, as it would have been
  // without it. What both have (an island with the same inputs) lives on; what goes is disposed, once.
  restoreContent()
  morph(document.body, next.body)
  // New server state for stores created on this page (live stores keep their values).
  const reg = (globalThis as Record<symbol, { serverState?: unknown }>)[STORES_KEY]
  if (reg) reg.serverState = undefined
}

let announcer: HTMLElement | undefined
function announce(): void {
  if (!announcer) {
    announcer = document.createElement('div')
    announcer.setAttribute('aria-live', 'assertive')
    announcer.setAttribute('aria-atomic', 'true')
    announcer.setAttribute('data-fyrqo-keep', '')
    announcer.style.cssText =
      'position:absolute;inline-size:1px;block-size:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap'
  }
  if (!announcer.isConnected) document.body.append(announcer)
  announcer.textContent = document.title
}

const find = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector)

/** Moves the focus to `target`, and the page with it unless `preventScroll`. */
function placeFocus(target: HTMLElement | null, preventScroll: boolean): void {
  if (!target) return
  if (!target.hasAttribute('tabindex') && !target.matches('a, button, input, select, textarea'))
    target.setAttribute('tabindex', '-1')
  target.focus({ preventScroll })
}

// Instant, like a real page load, even when the site sets `scroll-behavior: smooth`.
const jump = (left: number, top: number): void => scrollTo({ left, top, behavior: 'instant' })

/**
 * A reading position restored before the page was tall enough to reach it (part of it still to come: a stream, an
 * island, a page's own script): the browser stops short. Until the page gets there or the visitor scrolls, the entry
 * keeps this position, not the one the browser stopped at, and it is tried again as the page grows.
 */
let owed: [number, number] | undefined
const reached = (at: [number, number]): boolean =>
  Math.abs(scrollX - at[0]) < 1 && Math.abs(scrollY - at[1]) < 1
// The page is watched as it grows only while a position is owed. An observer of <html> for the page's whole life
// turns a height an app changes in its own ResizeObserver callback into a "ResizeObserver loop" error (<html> is
// never deeper than what changed), which error monitors record.
let growing: ResizeObserver | undefined
function owe(at: [number, number] | undefined): void {
  owed = at
  if (!at) {
    growing?.disconnect()
    return
  }
  growing ??= new ResizeObserver(() => {
    if (!owed) return
    jump(owed[0], owed[1])
    if (reached(owed)) owe(undefined)
  })
  growing.observe(document.documentElement)
}

function scroll(to: URL, saved: [number, number] | undefined, keep: boolean): void {
  owe(undefined)
  if (saved) {
    jump(saved[0], saved[1])
    if (!reached(saved)) owe(saved)
    return
  }
  if (keep) return
  const id = decodeURIComponent(to.hash.slice(1))
  const anchor = id ? document.getElementById(id) : null
  if (anchor) anchor.scrollIntoView({ behavior: 'instant' })
  else jump(0, 0)
}

function saveScroll(): void {
  if (owed && reached(owed)) owe(undefined)
  history.replaceState({ ...entry(), fyrqoScroll: owed ?? [scrollX, scrollY] }, '')
}

/* ---------------------------------------------------------------- navigate */

interface GoOptions extends NavigateOptions {
  type: Navigation['type']
  pop?: { state: HistoryState | null; uaTransition: boolean }
  /** The request of a form that is not sent by GET. */
  form?: RequestInit
}

/**
 * Closes the open overlays and leaves their history entries, so that what follows is written on the page's own.
 * An overlay that closed itself is stepping back over its entry, and that step arrives a moment later: an entry
 * written before it does (a link followed by the click that closed the menu) is the one the step walks out of.
 * So that step is waited for, and the entries of overlays still open are stepped over here, in one step.
 * After Back or Forward (`stay`) the entry arrived at is the page's: the overlays are closed, nothing is stepped.
 * A step that has not arrived after `NAV_STEP_TIMEOUT` is given up (`lost`): the page is written where history is.
 */
async function leaveLayers(stay?: unknown): Promise<void> {
  for (let lost = false; ; ) {
    if (!shared.stepping) {
      const depth = entry().fyrqoLayer
      closeLayers(null)
      if (stay || !depth || lost) return
      shared.stepping++
      history.go(-depth)
    }
    // `closeLayers` calls what is held when the last step has arrived, from inside its `popstate`. Carrying on
    // takes a turn of its own: an entry written in there is written while the browser is still arriving (it
    // then forgets the `:target` of a place gone to), and the page's other `popstate` listeners would be told
    // of the step with the next address already in place.
    await new Promise<void>((arrived) => {
      // A browser does not owe the page its step (the entry on top can be another frame's, and a handler of
      // the app's can refuse a traversal): without an end to the wait, no navigation would ever finish again.
      const late = setTimeout(() => {
        lost = true
        shared.stepping = 0
        for (const held of shared.held.splice(0)) held()
      }, NAV_STEP_TIMEOUT)
      shared.held.push(() => {
        clearTimeout(late)
        setTimeout(arrived)
      })
    })
  }
}

async function go(href: string, options: GoOptions): Promise<void> {
  const to = new URL(href, location.href)
  const from = current
  let cancelled = false
  const nav: Navigation = { from, to, type: options.type, cancel: () => (cancelled = true) }
  controller?.abort()
  const ctl = new AbortController()
  controller = ctl
  start(options.form ? 'submitting' : 'loading', to)
  emit('navigate-start', nav)
  try {
    for (const guard of [...shared.before]) {
      if ((await guard(nav)) === false) cancelled = true
      if (cancelled || ctl.signal.aborted) break
    }
    if (ctl.signal.aborted) return
    if (cancelled) {
      if (options.pop) {
        // Back/forward already moved to another entry: walk back to the one on screen, as many entries as it
        // moved. No entry is added, so history keeps its order; that walk arrives at the page on screen, which
        // starts nothing and asks no guard. (An entry not ours has no index: the URL is put back as before.)
        const steps = at - (options.pop.state?.fyrqoIndex ?? at)
        if (steps) history.go(steps)
        else history.pushState(null, '', from)
      }
      finish()
      emit('navigate-cancel', nav)
      return
    }
    // Only now may a `+loading` page take the place of what is on screen. Taking a page out disposes its
    // islands, and a guard that says no (an editor with unsaved changes) must find it as the visitor left it.
    if (!options.form) skeleton = setTimeout(() => showLoading(to), SHOW_AFTER)
    const page = options.form
      ? load(to, options.form, ctl.signal)
      : (takePrefetched(to) ?? load(to, {}, ctl.signal))
    const loaded = await page
    if (ctl !== controller) return
    const next = loaded.type.includes('text/html')
      ? new DOMParser().parseFromString(trustedHTML(loaded.html), 'text/html')
      : null
    if (options.form && !next) {
      // A form answered with something that is not a page (JSON, a file). Asking the browser to load its URL
      // would be a second request, and a GET where the form had posted: show the answer that is here, as the
      // browser would have. One it is told to keep is downloaded, and the visitor stays on the page; so they do
      // when there is nothing to show (204).
      const keep = loaded.res.headers.get('content-disposition') ?? ''
      // Only what cannot run a script is opened from the copy held here (JSON, text, a PDF, a picture). Anything
      // else (SVG, XML) would run as a page of the app without the headers its response came with: downloaded.
      const show = /^(text\/(plain|csv)|application\/(pdf|\S*json)|image\/(?!svg))/i.test(
        loaded.type,
      )
      if (loaded.status !== 204) {
        const file = URL.createObjectURL(await loaded.res.blob())
        if (ctl !== controller) return
        if (show && !/^attachment/i.test(keep)) {
          location.assign(file)
          return
        }
        const a = document.createElement('a')
        a.href = file
        a.download = /filename="?([^";]*)/i.exec(keep)?.[1] ?? ''
        a.click()
        // The download has the bytes by then: let go of the page's copy.
        setTimeout(URL.revokeObjectURL, 4e4, file)
      }
      finish()
      return
    }
    if (!next || meta(next).build !== config.build) {
      // Not a page, or a new deploy: let the browser load it.
      location.assign(loaded.url)
      return
    }
    // Nothing changes on screen until what the new page needs is here (a locale's catalogs, its stylesheets).
    // (Written twice so that without `css.split` it is the one call it always was.)
    await (typeof __FYRQO_CSS_SPLIT__ !== 'undefined' && __FYRQO_CSS_SPLIT__
      ? Promise.all([swapHooks()?.prepare(next), loadSheets(next)])
      : swapHooks()?.prepare(next))
    if (ctl !== controller) return
    const final = new URL(loaded.url)
    if (!final.hash) final.hash = to.hash
    // Overlays belong to the page being left, and so do their history entries: this page gets its own, on top
    // of the entry of the page it was chosen on.
    await leaveLayers(options.pop)
    if (ctl !== controller) return
    const here = entry()
    // A form answered on the page it was sent from (an error next to a field, or a redirect back): the visitor
    // has not gone anywhere.
    const inPlace = !!options.form && keyOf(final) === keyOf(from)
    // What the page asked to focus before: only an `autofocus` that is new says where to look now.
    const had = inPlace && find('[autofocus]')
    if (!options.pop) {
      saveScroll()
      // A form posted back to the same URL: replace instead of stacking. So does an overlay's entry that could
      // not be left (the step out of it was lost): the overlay is closed, and its entry would lead nowhere.
      const replace = options.replace || inPlace || !!here.fyrqoLayer
      const state: HistoryState = {
        fyrqo: 1,
        fyrqoIndex: (here.fyrqoIndex ?? at) + (replace ? 0 : 1),
      }
      if (replace) history.replaceState(state, '', final)
      else history.pushState(state, '', final)
    }
    at = entry().fyrqoIndex ?? at
    current = new URL(location.href)
    const run = (): void => {
      swap(next)
      swapHooks()?.apply(next)
    }
    const doc = document as Document & { startViewTransition?: (fn: () => void) => ViewTransition }
    const animate =
      config.viewTransition !== false &&
      !!doc.startViewTransition &&
      !options.pop?.uaTransition &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches
    if (animate) {
      const t = (doc.startViewTransition as (fn: () => void) => ViewTransition).call(doc, run)
      // A newer navigation may skip this animation: expected, not an error.
      t.ready.catch(() => {})
      t.finished.catch(() => {})
      await t.updateCallbackDone
    } else run()
    scroll(final, options.pop?.state?.fyrqoScroll, !!options.keepScroll || inPlace)
    if (inPlace) {
      // The reading position and the focus (the field, the button) stay, unless the answer marks where to
      // look: the first field it calls invalid, or else an `autofocus` it did not have before.
      const auto = find('[autofocus]')
      placeFocus(find('[aria-invalid="true"]') ?? (auto === had ? null : auto), false)
    } else if (!options.keepScroll)
      placeFocus(find('[autofocus]') ?? find('main h1') ?? find('h1') ?? find('main'), true)
    announce()
    finish()
    // Where it ended: after a redirect that is not where it was asked to go.
    const done = { ...nav, to: final }
    for (const fn of [...shared.after]) fn(done)
    emit('navigate-end', { ...done, status: loaded.status })
  } catch (error) {
    if (ctl.signal.aborted) return
    shared.error.value = error
    finish()
    if (emit('navigate-error', { ...nav, error })) location.assign(to.href)
  } finally {
    if (controller === ctl) controller = null
  }
}

shared.go = (href, options) => go(href, options)

/* ---------------------------------------------------------------- events */

function linkTarget(e: Event | Element): URL | null {
  // Composed clicks originate inside the shadow root. A host can still opt out.
  let a: HTMLAnchorElement | undefined
  for (const node of e instanceof Element ? [e] : e.composedPath()) {
    if (!(node instanceof Element)) continue
    if (node.hasAttribute('data-reload')) return null
    if (!a && node instanceof HTMLAnchorElement && node.hasAttribute('href')) a = node
  }
  if (!a || a.hasAttribute('download')) return null
  if (a.target && a.target !== '_self') return null
  const url = new URL(a.href, location.href)
  if (url.origin !== location.origin) return null
  // Files (images, PDFs, feeds) load natively.
  if (/\.\w+$/.test(url.pathname) && !/\.html?$/.test(url.pathname)) return null
  return url
}

// The outlet a page is swapped into is a custom element like any other: defined, so it matches `:defined` (code that
// waits for every element of the page, and the common `:not(:defined) { visibility: hidden }`, would wait forever).
if (!customElements.get('fyrqo-outlet'))
  customElements.define('fyrqo-outlet', class extends HTMLElement {})

// On `window`, after every handler on the page (islands' delegated ones on `document` included): a link an island
// handles itself (`preventDefault()`) is left alone.
window.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
    return
  const url = linkTarget(e)
  if (!url) return
  if (keyOf(url) === keyOf(current) && url.hash) {
    // Same page, new #hash: the browser scrolls; just record it. Chosen in an overlay, the place gets its entry
    // once the overlay's is left: on top of it, Back from the place would be the page with a menu's entry and
    // no menu.
    if (shared.stepping || entry().fyrqoLayer) {
      e.preventDefault()
      void leaveLayers().then(() => location.assign(url))
    }
    return
  }
  e.preventDefault()
  void go(url.href, { type: 'link' })
})

/** Forms whose submission is on its way. */
const submitting = new WeakSet<HTMLFormElement>()

/**
 * A form's fields as the browser sends them URL-encoded (HTML's "convert to a list of name-value pairs"): a file
 * is its name, and every line break in a name or a value is CRLF.
 */
const pairs = (data: FormData): URLSearchParams =>
  new URLSearchParams(
    [...data].map(([name, value]) =>
      [name, typeof value === 'string' ? value : value.name].map((text) =>
        text.replace(/\r\n?|\n/g, '\r\n'),
      ),
    ),
  )

window.addEventListener('submit', (e) => {
  if (e.defaultPrevented) return
  const form = e.target as HTMLFormElement
  const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null
  if (
    Element.prototype.closest.call(form, '[data-reload]') ||
    submitter?.hasAttribute('data-reload')
  )
    return
  // Read from the attributes, never from the form's properties: those are its fields' (`form.action` is the
  // field named `action`). The button's own `formaction` and the rest come first, as in HTML.
  const read = (name: string): string =>
    ((submitter && attr(submitter, `form${name}`)) ?? attr(form, name) ?? '').toLowerCase()
  // HTML's keywords: anything else is GET.
  const method = /^(post|dialog)$/.test(read('method')) ? read('method') : 'get'
  const target = read('target')
  if (method === 'dialog' || (target && target !== '_self')) return
  // An empty or missing action is the page itself; any other is read against the document's base URL.
  const action = new URL(
    ((submitter && attr(submitter, 'formaction')) ?? attr(form, 'action')) || location.href,
    document.baseURI,
  )
  if (action.origin !== location.origin) return
  const enctype = read('enctype')
  // text/plain: left to the browser, whose encoding a fetch can't reproduce.
  if (enctype === 'text/plain') return
  const data = new FormData(form, submitter)
  e.preventDefault()
  if (method === 'get') {
    action.search = pairs(data).toString()
    void go(action.href, { type: 'form' })
    return
  }
  // A second click while the first submission is on its way sends nothing.
  if (submitting.has(form)) return
  submitting.add(form)
  // A post can change the session (signing in or out): pages fetched before it may be stale.
  for (const key of prefetched.keys()) drop(key)
  // One key per submission: a server that keeps them (`export const idempotent`) runs a retried one once.
  const key = { 'idempotency-key': `"${crypto.randomUUID()}"` }
  void go(action.href, {
    type: 'form',
    form: {
      method: method.toUpperCase(),
      // The content type as a form sends it (a fetch would add a charset to it).
      ...(enctype === 'multipart/form-data'
        ? { body: data, headers: key }
        : {
            body: pairs(data),
            headers: { ...key, 'content-type': 'application/x-www-form-urlencoded' },
          }),
    },
  }).finally(() => submitting.delete(form))
})

window.addEventListener('popstate', (e) => {
  const state: HistoryState | null = e.state
  // Back closed an overlay (dialog, menu): stay on this page.
  const closed = closeLayers(state)
  const url = new URL(location.href)
  const same = keyOf(url) === keyOf(current)
  if (same) current = url
  if (closed || same) {
    // Another entry of the page on screen (an overlay's, a #hash, the way back from a refused step, or the
    // router's own step out of an overlay's entry).
    at = state?.fyrqoIndex ?? at
    return
  }
  void go(url.href, {
    type: 'pop',
    pop: {
      state,
      uaTransition: e.hasUAVisualTransition,
    },
  })
})

// A link to a #hash of this page: the browser adds the entry. Give it its place, so a step over it is counted.
addEventListener('hashchange', () => {
  if (!history.state) history.replaceState({ fyrqo: 1, fyrqoIndex: ++at }, '')
})

// Popovers and dialogs get a history entry while open, so the back button (Android back,
// the iOS swipe) closes them instead of leaving the page. Opt out with `data-no-history`.
const layerOf = new WeakMap<Element, () => void>()
document.addEventListener(
  'toggle',
  (e) => {
    const el = e.target as HTMLElement
    const dialog = el.tagName === 'DIALOG'
    if (
      !(dialog || el.matches?.('[popover]:not([popover="manual"])')) ||
      el.closest('[data-no-history]')
    )
      return
    if ((e as ToggleEvent).newState === 'open') {
      if (!layerOf.has(el))
        layerOf.set(
          el,
          historyLayer(() => (dialog ? (el as HTMLDialogElement).close() : el.hidePopover())),
        )
    } else {
      layerOf.get(el)?.()
      layerOf.delete(el)
    }
  },
  true,
)

// The entry on screen keeps its reading position up to date: Back and Forward leave a page without a word,
// and the entry current by then is the next page's. Not while a navigation runs: after Back or Forward the
// current entry is already the next page's, with the page being left still on screen.
const noteScroll = (): void => {
  if (!controller) saveScroll()
}
if ('onscrollend' in window) addEventListener('scrollend', noteScroll)
else {
  // Without `scrollend` (Safari before 26.2): once the scrolling has rested for a moment.
  let rest: ReturnType<typeof setTimeout> | undefined
  addEventListener(
    'scroll',
    () => {
      clearTimeout(rest)
      rest = setTimeout(noteScroll, 100)
    },
    { passive: true },
  )
}
// Leaving the document for good: the last position is written. Not when the page goes into the back/forward cache
// (`persisted`): it comes back as it was, scroll included, and Chrome evicts a page that writes history while it is
// put away (Lighthouse: "Page prevented back/forward cache restoration").
window.addEventListener('pagehide', (e) => e.persisted || noteScroll())
// The position owed is tried again each time the page grows (`growing`), and given up once the visitor scrolls themselves.
for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'])
  addEventListener(type, () => owe(undefined), { capture: true, passive: true })

// Restored from the back/forward cache: nothing is loading any more.
addEventListener('pageshow', (e) => {
  if ((e as PageTransitionEvent).persisted && shared.state.value !== 'idle') finish()
})

/* ---------------------------------------------------------------- prefetch */

const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
  ?.saveData
if (config.prefetch !== 'none' && !saveData) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const intent = (e: Event, delay: number): void => {
    const url = linkTarget(e)
    if (
      !url ||
      keyOf(url) === keyOf(current) ||
      (e.target as Element).closest('[data-no-prefetch]')
    )
      return
    clearTimeout(timer)
    timer = setTimeout(() => prefetch(url), delay)
  }
  document.addEventListener('pointerover', (e) => intent(e, 60), { passive: true })
  document.addEventListener('touchstart', (e) => intent(e, 0), { passive: true })
  document.addEventListener('focusin', (e) => intent(e, 0))
  if (config.prefetch === 'viewport' && 'IntersectionObserver' in window) {
    const seen = new WeakSet<Element>()
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        io.unobserve(entry.target)
        const url = entry.target.closest('[data-reload]') ? null : linkTarget(entry.target)
        if (url && keyOf(url) !== keyOf(current)) prefetch(url)
      }
    })
    const watch = (): void => {
      for (const a of document.querySelectorAll('a[href]:not([data-no-prefetch])'))
        if (!seen.has(a)) {
          seen.add(a)
          io.observe(a)
        }
    }
    watch()
    document.addEventListener('fyrqo:navigate-end', watch)
  }
}

// What the server sent for this page's forms, disclosures and dialogs, before the visitor changes anything.
remember()
history.scrollRestoration = 'manual'
history.replaceState({ ...entry(), fyrqo: 1, fyrqoIndex: at }, '')
// Loaded again (a reload, or Back from another site): the entry says where the visitor was, and the browser
// does not restore it, having been told not to.
scroll(current, entry().fyrqoScroll, true)
