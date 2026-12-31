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
  NAV_FETCH_TIMEOUT,
  NAV_FOCUS_MAX_ENTRIES,
  NAV_FRAME_TIMEOUT,
  NAV_HEADER,
  NAV_LOADING_AFTER,
  NAV_PREFETCH_MAX_BYTES,
  NAV_PREFETCH_MAX_ENTRIES,
  NAV_PREFETCH_TTL,
  NAV_SHOW_AFTER,
} from '#config/defaults-navigation'
import { RESOURCE_COPY, STORES_KEY, SWAP_KEY } from '#config/keys'
import { readersPage } from '#i18n/files'
import type { LoadingPage } from '#router/match'
import { leave } from './leave.ts'
import {
  attr,
  begin,
  type Marked,
  mergeHead,
  morph,
  type Noted,
  ready,
  scrolls,
  served,
} from './morph.ts'
import {
  closeAbove,
  closeLayers,
  type Entry,
  historyLayer,
  type NavigateOptions,
  type Navigation,
  note,
  settle,
  shared,
} from './navigation.ts'
import './press.ts'
import { parsePage, trustedHTML } from './trusted.ts'

interface Config {
  /** `hover` (default), `viewport` or `none`. */
  prefetch?: 'hover' | 'viewport' | 'none'
  /** Animate swaps with View Transitions. Default true. */
  viewTransition?: boolean
  /** Milliseconds before `data-nav` is set, so fast navigations never flash a loader. */
  showAfter?: number
  loadingAfter?: number
  fetchTimeout?: number
  prefetchTtl?: number
  prefetchMaxEntries?: number
  prefetchMaxBytes?: number
  /** Milliseconds to wait for the next page's new stylesheets before swapping anyway. */
  cssTimeout?: number
  /** Build id: a different one on the next page means new code, so load it fully. */
  build?: string
  /** URL of the prerendered `+loading` pages. */
  loading?: string
}

interface Loaded {
  url: string
  /** The page, if it is one. */
  html?: string
  /** What else a form was answered with. That of a link is unread: the browser asks for it. */
  file?: Blob
  /** The response's `Cache-Control` said `no-store`: never kept for later. */
  noStore: boolean
  /** When the server answered (`performance.now()`). */
  at: number
  res: Response
}

/** Set by `fyrqo/i18n`, once an island has loaded it: the locale changes with the page. */
interface SwapHooks {
  apply: (next: Document) => void
}
const swapHooks = (): SwapHooks | undefined =>
  typeof __FYRQO_I18N_ON__ !== 'undefined' && __FYRQO_I18N_ON__
    ? (globalThis as Record<symbol, SwapHooks | undefined>)[SWAP_KEY]
    : undefined

/** What a form sends. Sent again unchanged without an answer, it is the same request, with the same key. */
interface Sent {
  request: Request
  /** Its fields and where it goes, until it is answered. */
  fields: string
  /** The fields as they are sent, unless there can be files among them (`multipart/form-data`). */
  text: URLSearchParams | null
  /** Whether it is on its way. */
  busy?: boolean
}

interface HistoryState extends Entry {
  fyrqo?: 1
  fyrqoScroll?: [number, number]
}

/** The current entry's state: ours, with whatever the page put there. */
const entry = (): HistoryState => history.state ?? {}

const root = document.documentElement
const PROGRESS = '--fyrqo-nav-progress'
/** What tells the server that the router asks. */
const HEADERS = { [NAV_HEADER]: '1', accept: 'text/html' }
const meta = (doc: Document): Config => {
  try {
    return JSON.parse(doc.querySelector<HTMLMetaElement>('meta[name="fyrqo-nav"]')?.content ?? '{}')
  } catch {
    return {}
  }
}
const config = meta(document)
/** The rules for the page's policy, in the mark of its build (`build#rules`). */
const policyOf = (build = ''): string => build.split('#')[1] ?? ''
/** From now on the browser loads the pages: this one is of an older version of the app, or of another session. */
const outdated = (): void => {
  config.build = `#${policyOf(config.build)}`
}

/** Whether this page is of a session that is over. */
let over = false
/** The session ended or another one began: the copies that `resource` saved are not for the next visitor. */
function forget(): void {
  outdated()
  over = true
  try {
    for (const storage of [sessionStorage, localStorage])
      for (const key of Object.keys(storage))
        if (key.startsWith(RESOURCE_COPY)) storage.removeItem(key)
  } catch {
    // The browser gives the page no storage.
  }
}
const SHOW_AFTER = config.showAfter ?? NAV_SHOW_AFTER
const PREFETCH_TTL = config.prefetchTtl ?? NAV_PREFETCH_TTL
const maxPages = config.prefetchMaxEntries ?? NAV_PREFETCH_MAX_ENTRIES
const maxBytes = config.prefetchMaxBytes ?? NAV_PREFETCH_MAX_BYTES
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
/** Until the page of the link that is pointed at is fetched ahead. */
let pointed: ReturnType<typeof setTimeout> | undefined
/** The router moves the focus: it is not the visitor who points at a link. */
let placing: boolean | undefined
let controller: AbortController | undefined
/** What asked for the navigation that runs: Back or Forward. */
let pendingPop: GoOptions['pop']
const pageUrl = () => new URL(location.href)
let current = pageUrl()
/** The index of the entry whose page is on screen: where a refused Back or Forward returns to. */
let at = entry().fyrqoIndex ?? 0
let trickle: ReturnType<typeof setInterval> | undefined
let reveal: ReturnType<typeof setTimeout> | undefined
let skeleton: ReturnType<typeof setTimeout> | undefined
let handed: ReturnType<typeof setTimeout> | undefined

const keyOf = (url: URL): string => url.pathname + url.search
/** The addresses that turned out to be no pages (a file): links to them are the browser's. */
const files = new Set<string>()

/* ---------------------------------------------------------------- stylesheets */

/**
 * `css.split`: pages have stylesheets of their own. The build defines it, so an app without it ships none of the code
 * below (unused costs nothing); undefined (the router's own tests set it on `globalThis`) is off. Written out where
 * it is read: a constant holding it would be kept, and the code with it.
 */
declare const __FYRQO_CSS_SPLIT__: boolean | undefined
/** The app has `i18n`. */
declare const __FYRQO_I18N_ON__: boolean | undefined
/** The languages of a page share its address (`i18n.routing` `query` or `none`). */
declare const __FYRQO_I18N_ONE_ADDRESS__: boolean | undefined

const headLinks = (doc: Document) =>
  doc.head.querySelectorAll<HTMLLinkElement & Marked>('link[rel=stylesheet]')

/** Sheets loading for the next page, and the media each had: off (`not all`) until the swap. */
let loadingSheets: [HTMLLinkElement, string | null][] = []

/** The next page's sheets apply now, with the page: as they are in it, so the merge keeps them in place. */
function settleSheets(discard?: boolean): void {
  for (const [el, media] of loadingSheets)
    if (discard) el.remove()
    else if (media === null) el.removeAttribute('media')
    else el.media = media
  loadingSheets = []
}

/**
 * Stage missing links without changing the current cascade. Wait for each load or failure up to
 * cssTimeout. An aborted navigation must release its links before the next checks the head.
 */
function loadSheets(next: Document, signal: AbortSignal): Promise<void> {
  // Match mergeHead's keys, including media and integrity, without serializing unrelated scripts.
  const links = new Map<string, HTMLLinkElement>()
  for (const link of headLinks(document)) links.set(link.outerHTML, link)
  let remaining = 0
  let previous: HTMLLinkElement | undefined
  return new Promise<void>((done) => {
    let timeout: ReturnType<typeof setTimeout> | undefined
    const finish = () => {
      clearTimeout(timeout)
      done()
    }
    signal.onabort = () => {
      settleSheets(true)
      finish()
    }
    for (const want of headLinks(next)) {
      const kept = links.get(want.outerHTML)
      if (kept) {
        previous = kept
        continue
      }
      remaining++
      const el = document.importNode(want, true)
      loadingSheets.push([el, attr(want, 'media')])
      el.media = 'not all'
      el.onload = el.onerror = () => {
        el.onload = el.onerror = null
        if (!--remaining) finish()
      }
      if (previous) previous.after(el)
      else document.head.append(el)
      previous = el
    }
    if (remaining) timeout = setTimeout(done, config.cssTimeout ?? NAV_CSS_TIMEOUT)
    else done()
  })
}

/* ---------------------------------------------------------------- state */

/**
 * The variable is written only while `data-nav` shows the navigation. Every element inherits it: each change makes the
 * browser work out the style of the whole page again, which a navigation that is over at once has no use for.
 */
function setProgress(value: number): void {
  const p = Math.min(1, value)
  shared.progress.value = p
  if (root.dataset.nav) root.style.setProperty(PROGRESS, String(p))
}

/* ---------------------------------------------------------------- +loading */

/** The deepest first. The build writes them. */
let loadingPages: LoadingPage[] = []
if (config.loading) {
  const url = config.loading
  const fetchLoading = (): void => {
    fetch(url)
      .then((r) => r.json())
      .then((pages) => {
        loadingPages = pages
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
  const page = loadingPages.find((p) => to.pathname.match(p.test))
  if (!page || stashed || !current.pathname.match(page.test)) return
  const outlet = [...document.querySelectorAll('fyrqo-outlet')].at(-1)
  if (!outlet) return
  const skeleton = document.createElement('div')
  skeleton.slot = SLOT
  skeleton.style.display = 'contents'
  skeleton.innerHTML = trustedHTML(page.in?.[root.lang] ?? page.html)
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

function stopTimers(): void {
  // (One list of timers in every browser: `clearTimeout` ends an interval too.)
  for (const timer of [reveal, skeleton, handed, trickle]) clearTimeout(timer)
}

function start(kind: 'loading' | 'submitting', to: URL): void {
  stopTimers()
  shared.state.value = kind
  shared.to.value = to
  shared.error.value = null
  root.style.removeProperty(PROGRESS)
  setProgress(0.08)
  trickle = setInterval(
    () => setProgress(shared.progress.value + (0.85 - shared.progress.value) * 0.08),
    200,
  )
  // Progress only. The page stays whole while the guards are asked: see `go`.
  reveal = setTimeout(() => {
    root.dataset.nav = kind
    setProgress(shared.progress.value)
  }, SHOW_AFTER)
}

function finish(): void {
  restoreContent()
  stopTimers()
  setProgress(1)
  shared.state.value = 'idle'
  shared.to.value = null
  delete root.dataset.nav
}

/**
 * Lets the browser load a page. What shows that it is on its way does so until it is there, but not for ever: what the
 * server sends can be a file, which leaves this page on screen. `answered`: a form was, or the session is another one.
 * Then what was typed here goes, which Firefox puts back when the open address is loaded again.
 */
function browse(href: string, answered?: unknown): void {
  handed = setTimeout(finish, NAV_FETCH_TIMEOUT)
  if (answered && !href.includes('#')) location.assign(href)
  else leave(href)
}

const emit = (name: string, detail: unknown): boolean =>
  document.dispatchEvent(new CustomEvent(`fyrqo:${name}`, { detail, cancelable: true }))

/* ---------------------------------------------------------------- fetch */

/** Asks for the page of `url`, or sends a form. */
async function load(url: URL, signal: AbortSignal, form?: Sent): Promise<Loaded> {
  // The timeout belongs to the request, even after a click takes a pending prefetch. A form has none unless the app
  // sets one, as in a browser without the router: an upload and an action take the time they take.
  const idle = config.fetchTimeout ?? (form ? 0 : NAV_FETCH_TIMEOUT)
  const stop = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const reset = () => {
    clearTimeout(timer)
    if (idle > 0) timer = setTimeout(() => stop.abort(), idle)
  }
  // `fetch` does not tell when it has sent a form's files, so its time starts with the answer then.
  if (!form || form.text) reset()
  try {
    return await receive(url, AbortSignal.any([signal, stop.signal]), reset, form)
  } finally {
    clearTimeout(timer)
  }
}

async function receive(
  url: URL,
  signal: AbortSignal,
  reset: () => void,
  form?: Sent,
): Promise<Loaded> {
  // A copy of the form's request: the same one can be sent again. Chrome's developer tools do not show the fields of a
  // copy, so they are given once more.
  const res = await fetch(form?.request.clone() ?? new Request(url, { headers: HEADERS }), {
    signal,
    body: form?.text ?? null,
  })
  reset()
  const { headers, body } = res
  // (Also when nobody waits for this answer any more, or it was fetched ahead.)
  if (headers.get(NAV_HEADER) === 'session') forget()
  // Exact progress only for uncompressed bodies: otherwise the length is of the compressed bytes.
  const total = headers.get('content-encoding') ? 0 : Number(headers.get('content-length'))
  let size = 0
  const whole = (): Response =>
    new Response(
      body?.pipeThrough(
        new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
          transform(chunk, out) {
            reset()
            size += chunk.length
            if (total) setProgress(Math.max(shared.progress.value, 0.2 + (0.75 * size) / total))
            out.enqueue(chunk)
          },
        }),
      ),
      { headers },
    )
  const loaded: Loaded = {
    url: res.url || url.href,
    noStore: /no-store/i.test(headers.get('cache-control') ?? ''),
    at: performance.now(),
    res,
  }
  if (headers.get('content-type')?.includes('text/html') && !kept(headers))
    loaded.html = await whole().text()
  else if (form) loaded.file = await whole().blob()
  else files.add(keyOf(url))
  return loaded
}

const disposition = (headers: Headers): string => headers.get('content-disposition') ?? ''
/** Whether the answer is a file to keep, whatever is in it. */
const kept = (headers: Headers): boolean => /^attachment/i.test(disposition(headers))

/** The name of a file as browsers read it: `filename*` first, which can hold any letter. */
function nameOf(headers: Headers): string | undefined {
  const text = disposition(headers)
  try {
    const name = /filename\*=utf-8'[^']*'([^\s;]+)/i.exec(text)?.[1]
    if (name) return decodeURIComponent(name)
  } catch {
    // It is not what it says: the plain one.
  }
  return /filename="?([^";]+)/i.exec(text)?.[1]
}

/** Lets go of a prefetched page. Unless a navigation `took` it, its request stops too: nothing waits for it. */
function drop(key: string, took?: AbortSignal): Promise<Loaded> | undefined {
  const hit = prefetched.get(key)
  if (!hit) return
  prefetched.delete(key)
  prefetchedBytes -= hit.size
  clearTimeout(hit.timer)
  if (!took) hit.stop.abort()
  else took.addEventListener('abort', () => hit.stop.abort(), { once: true })
  return hit.page
}

/** Keeps what is held within its limits: the oldest pages go first. */
function trim(): void {
  for (const key of prefetched.keys())
    if (prefetched.size > maxPages || prefetchedBytes > maxBytes) drop(key)
}

function prefetch(url: URL): void {
  const key = keyOf(url)
  if (prefetched.has(key)) return
  const stop = new AbortController()
  const hit: Prefetched = {
    page: load(url, stop.signal),
    size: 0,
    stop,
    // Expired pages go when they expire: hovering over many links doesn't keep every page until the next hover.
    timer: setTimeout(() => drop(key), PREFETCH_TTL),
  }
  prefetched.set(key, hit)
  // Once it has answered: counted by its size, or let go when it failed, is a file (which stops there) or is
  // `no-store` (such a page is used only by a navigation already waiting for it). Not if it went meanwhile (expired,
  // pushed out, taken).
  const settle = (p?: Loaded): void => {
    if (prefetched.get(key) !== hit) return
    if (!p?.html || p.noStore) drop(key)
    else {
      prefetchedBytes += hit.size = p.html.length * 2
      trim()
    }
  }
  hit.page.then(settle, () => settle())
  trim()
}

/* ---------------------------------------------------------------- render */

/** The elements of the page in their order, each before those in its shadow root. */
const deep = (root: ParentNode): (Noted & HTMLElement)[] =>
  [...root.querySelectorAll<HTMLElement>('*')].flatMap((el) =>
    el.shadowRoot ? [el, ...deep(el.shadowRoot)] : el,
  )

/**
 * Closes what the visitor opened over the page in the shadow roots of its elements, which may stay. What is open because
 * the server says so (`open` on the element) is part of the page, and a manual popover (messages) closes by itself.
 */
function closeInside(): void {
  for (const { shadowRoot, $$html } of deep(document))
    if (shadowRoot && !/^<[^>]* open\b/.test($$html ?? ''))
      for (const over of shadowRoot.querySelectorAll<HTMLDialogElement>(
        'dialog:modal,:popover-open:not([popover=manual])',
      ))
        over.matches(':modal') ? over.close() : over.hidePopover()
}

/**
 * Loads the texts of the islands of `next`, if it is in another language. Not by `fyrqo/i18n`, which comes with the
 * first island: one whose code is still on its way stays over the change of page, and starts in the new language.
 */
function loadTexts(next: Document): Promise<unknown> | undefined {
  if (attr(next.documentElement, 'lang') === attr(root, 'lang')) return
  const islands = next.querySelectorAll('fyrqo-island[data-l]')
  return Promise.all([...islands].map((el) => import(`${attr(el, 'data-l')}`)))
}

/** Puts `next` in. `same`: it is the page that is open, answered again. `left`: what it had open is done with. */
function swap(next: Document, same: boolean, left: boolean): void {
  // Read while the page is as it was drawn: with the next page's sheets in, all of it would be styled again for that.
  const restore = scrolls(document.body)
  // Overlays belong to the page being left. A dialog the server sent open is not one: it is part of the page,
  // and the morph decides whether it stays open.
  for (const el of document.querySelectorAll<HTMLElement>(':popover-open')) el.hidePopover()
  for (const el of document.querySelectorAll<HTMLDialogElement>('dialog[open]'))
    if (!served.get(el)) el.close()
  if (left) closeInside()
  if (typeof __FYRQO_CSS_SPLIT__ !== 'undefined' && __FYRQO_CSS_SPLIT__) settleSheets()
  mergeHead(next)
  // The language and its direction (`fyrqo/i18n`): a page in another locale brings both.
  for (const a of ['lang', 'dir']) {
    const v = attr(next.documentElement, a)
    // Written again, the same language would still make the browser work out the style of every element.
    if (v === attr(root, a)) continue
    if (v) root.setAttribute(a, v)
    else if (a === 'dir') root.removeAttribute(a)
  }
  // The `+loading` page was a placeholder: the page under it is morphed into the new one, as it would have been
  // without it. What both have (an island with the same inputs) lives on; what goes is disposed, once.
  restoreContent()
  files.clear()
  morph(document.body, next.body, restore, same)
  // The stores read what this page brought.
  const reg = (globalThis as Record<symbol, { serverState?: unknown }>)[STORES_KEY]
  if (reg) reg.serverState = undefined
}

let announcer: HTMLElement | undefined
function announce(): void {
  if (!announcer) {
    announcer = document.createElement('div')
    announcer.setAttribute('aria-live', 'assertive')
    announcer.setAttribute('aria-atomic', 'true')
    announcer.dataset.fyrqoKeep = ''
    announcer.style.cssText =
      'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap'
  }
  if (!announcer.isConnected) document.body.append(announcer)
  announcer.textContent = document.title
}

const find = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector)

/** Moves the focus to `target`, and the page with it unless `preventScroll`. Gives whether it has the focus. */
function placeFocus(target: unknown, preventScroll: boolean): boolean {
  if (!(target instanceof HTMLElement)) return false
  const focus = (): void => {
    placing = true
    target.focus({ preventScroll })
    placing = false
  }
  focus()
  // What takes no focus by itself (a heading, a section) does so while it has it. Longer, and each click in a section
  // would give the section the focus, and Tab would leave out what is in the shadow root of one. (One that has it from
  // the page before loses it a moment later, as this page brought no `tabindex`. An element that passed it on to a field
  // in it would leave out that field.)
  if (
    !target.matches('[tabindex],a[href],button,input,select,textarea') &&
    !target.shadowRoot?.activeElement
  ) {
    target.tabIndex = 0
    target.addEventListener('blur', () => target.removeAttribute('tabindex'), { once: true })
    focus()
  }
  return document.activeElement === target
}

/** Finds what had the focus on the pages that were left, by the place of their entry. */
const focused = new Map<number, () => Element | undefined>()

/** Notes what has the focus on the page that is left. The pages left first are forgotten first. */
function noteFocus(): void {
  const { activeElement: el } = document
  if (!el) return
  // A link by its address: the list that it is in can be another one by then. (Not the start of the page, which only the
  // router gave the focus.)
  const href = attr(el, 'href')
  const like = href ? `[href=${JSON.stringify(href)}]` : `${el.localName}:not(h1,main)`
  const alike = (): Element[] => [...document.body.querySelectorAll(like)]
  const nth = alike().indexOf(el)
  focused.set(at, () => alike()[nth])
  for (const old of focused.keys()) if (focused.size > NAV_FOCUS_MAX_ENTRIES) focused.delete(old)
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
    jump(...owed)
    if (reached(owed)) owe(undefined)
  })
  growing.observe(root)
}

/** The next frame. A window that nobody sees draws none, and the page goes on all the same. */
const frame = (): Promise<unknown> =>
  new Promise((on) => {
    requestAnimationFrame(on)
    setTimeout(on, NAV_FRAME_TIMEOUT, 1)
  })

/** Scrolls to where the page of `to` opens. Gives the element that its #fragment names. */
function scroll(
  to: URL,
  saved: [number, number] | undefined,
  keep: boolean | undefined,
): HTMLElement | null | undefined {
  owe(undefined)
  if (saved) {
    jump(...saved)
    if (!reached(saved)) owe(saved)
    return
  }
  if (keep) return
  let id = to.hash.slice(1)
  try {
    id = decodeURIComponent(id)
  } catch {
    /* A literal percent sign is legal in an id. */
  }
  const anchor = document.getElementById(id)
  if (anchor) anchor.scrollIntoView({ behavior: 'instant' })
  else jump(0, 0)
  return anchor
}

/**
 * Notes `state` with the entry on screen. A browser refuses that after some hundred changes in a few seconds, which the
 * app may have made: the entry is without the note then, and the page goes on.
 */
function noteEntry(state: HistoryState): void {
  try {
    history.replaceState(state, '')
  } catch {}
}

function saveScroll(): void {
  if (owed && reached(owed)) owe(undefined)
  noteEntry({ ...entry(), fyrqoScroll: owed ?? [scrollX, scrollY] })
}

/* ---------------------------------------------------------------- navigate */

interface GoOptions extends NavigateOptions {
  type: Navigation['type']
  pop?: { state: HistoryState | null; uaTransition: boolean }
  /** A form that is not sent by GET. */
  form?: Sent
}

/**
 * Closes the open overlays and leaves their history entries, so that what follows is written on the page's own.
 * An overlay that closed itself is stepping back over its entry, and that step arrives a moment later: an entry
 * written before it does (a link followed by the click that closed the menu) is the one the step walks out of.
 * So that step is waited for, and the entries of overlays still open are stepped over here, in one step.
 * After Back or Forward (`stay`) the entry arrived at is the page's: the overlays are closed, nothing is stepped.
 * An entry that has to stay (`settle`), or whose step was lost, stays under the page's.
 */
async function leaveLayers(stay?: unknown): Promise<void> {
  for (let told = stay; ; ) {
    // `closeLayers` calls what is held when the last step has arrived, from inside its `popstate`. Carrying on
    // takes a turn of its own: an entry written in there is written while the browser is still arriving (it
    // then forgets the `:target` of a place gone to), and the page's other `popstate` listeners would be told
    // of the step with the next address already in place.
    if (shared.stepping) await new Promise((on) => shared.held.push(() => setTimeout(on)))
    else {
      closeAbove()
      // What closes tells the app by the next frame, and that can write to the address of the page being left.
      if (!told && entry().fyrqoLayer) told = await frame()
      else {
        if (!stay) settle()
        if (!shared.stepping) return
      }
    }
  }
}

async function go(href: string, options: GoOptions): Promise<void> {
  // The app can have changed the address of its page (`history.replaceState`). After Back or Forward it is that of the
  // page to come.
  if (!options.pop && !(pendingPop && controller)) current = pageUrl()
  const to = new URL(href, location.href)
  const from = current
  let cancelled = false
  const nav: Navigation = { from, to, type: options.type, cancel: () => (cancelled = true) }
  // Clicked as soon as it was pointed at: the navigation asks for the page.
  clearTimeout(pointed)
  controller?.abort()
  const ctl = new AbortController()
  const { signal } = ctl
  controller = ctl
  pendingPop = options.pop
  start(options.form ? 'submitting' : 'loading', to)
  emit('navigate-start', nav)
  /** The address of the page that is being put in. */
  let arrived: URL | undefined
  try {
    for (const guard of [...shared.before]) {
      if ((await guard(nav)) === false) cancelled = true
      if (cancelled || signal.aborted) break
    }
    if (signal.aborted) return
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
    if (!options.form)
      skeleton = setTimeout(showLoading, config.loadingAfter ?? NAV_LOADING_AFTER, to)
    const { build } = config
    const page = options.form
      ? load(to, signal, options.form)
      : (drop(keyOf(to), signal) ?? load(to, signal))
    const loaded = await page
    const { html, file } = loaded
    let { status, headers } = loaded.res
    if (options.form) {
      // Nobody answered for the app (a proxy's `502`), or it asks to come again (`Retry-After`): no answer yet.
      if (!html?.includes('fyrqo-nav') && (status > 501 || headers.has('retry-after')))
        throw Error(`HTTP ${status}`)
      options.form.fields = ''
      shared.drop?.()
    }
    if (signal.aborted) return
    const final = new URL(loaded.url)
    final.hash ||= to.hash
    const out = headers.get('location')
    if (status === 204 && headers.has(NAV_HEADER) && out) {
      // It leads to where only the document can go.
      const target = new URL(out, final)
      if (!/^https?:$/.test(target.protocol)) throw Error('Unsupported redirect protocol')
      browse(target.href, true)
      return
    }
    if (html === undefined || final.origin !== location.origin) {
      // No page: the one on screen stays, also when there is nothing to show (204).
      finish()
      emit('navigate-cancel', nav)
      if (status === 204) return
      if (!file) {
        // The browser asks for it: it shows how far a file is, and can stop it. Nothing more of it comes here.
        ctl.abort()
        leave(final.href)
        return
      }
      // A form's answer that is no page (JSON, a file). Asking the browser to load its URL would be a second request,
      // and a GET where the form had posted: show the answer that is here, as the browser would have. One it is told
      // to keep is downloaded.
      // Only what cannot run a script is opened from the copy held here (JSON, text, a PDF, a picture). Anything
      // else (SVG, XML) would run as a page of the app without the headers its response came with: downloaded.
      const copy = URL.createObjectURL(file)
      if (
        /^(text\/(plain|csv)|application\/(pdf|\S*json)|image\/(?!svg))/i.test(file.type) &&
        !kept(headers)
      ) {
        location.assign(copy)
        return
      }
      const a = document.createElement('a')
      a.href = copy
      a.download = nameOf(headers) || final.pathname.replace(/.*\//, '')
      a.click()
      // The download has the bytes by then: let go of the page's copy.
      setTimeout(URL.revokeObjectURL, 4e4, copy)
      return
    }
    const next = parsePage(html)
    // A prerendered page can be in another language than the reader's: a host that serves files has one address for
    // all of them. Their file takes its place before it is judged: it can be of another build.
    if (typeof __FYRQO_I18N_ONE_ADDRESS__ !== 'undefined' && __FYRQO_I18N_ONE_ADDRESS__) {
      const file = await readersPage(next, final, (path) => load(new URL(path, final), signal))
      headers = file ?? headers
      if (signal.aborted) return
    }
    const theirs = meta(next).build
    // What another version of the app answers to a form is in this answer only: it is shown, without the scripts of
    // that version. Not under another policy, nor after a redirect: the page it led to can be loaded again. HTML that
    // says no version is no page of the app.
    const other =
      theirs &&
      theirs !== build &&
      options.form &&
      !loaded.res.redirected &&
      policyOf(theirs) === policyOf(build)
    if (other) {
      for (const el of next.querySelectorAll('script:not([type*=json])')) el.remove()
      // Its styles are still to load. Those of the page that is open stay beside them.
      for (const el of headLinks(document)) el.$$page = null
      outdated()
    }
    if ((theirs !== build && !other) || !ready(next, headers)) {
      // A new deploy, or scripts that only the browser can judge: let it load the page.
      browse(final.href, options.form)
      return
    }
    arrived = final
    // Nothing changes on screen until what the new page needs is here (its islands' texts, its stylesheets).
    // (Written out where it is used, so that nothing of it is left in an app without it.)
    const texts =
      typeof __FYRQO_I18N_ON__ !== 'undefined' && __FYRQO_I18N_ON__ ? loadTexts(next) : undefined
    await (typeof __FYRQO_CSS_SPLIT__ !== 'undefined' && __FYRQO_CSS_SPLIT__
      ? Promise.all([texts, loadSheets(next, signal)])
      : texts)
    if (signal.aborted) return
    // Overlays belong to the page being left, and so do their history entries: this page gets its own, on top
    // of the entry of the page it was chosen on.
    await leaveLayers(options.pop)
    if (signal.aborted) return
    const here = entry()
    // A form answered on the page it was sent from (an error next to a field, or a redirect back): the visitor
    // has not gone anywhere.
    const same = keyOf(final) === keyOf(from)
    const inPlace = options.form && same
    // What the page asked to focus before: only an `autofocus` that is new says where to look now.
    const had = inPlace && find('[autofocus]')
    if (!options.pop) {
      saveScroll()
      // The entry that is left can be that of an overlay, which stayed on the page's own.
      at = here.fyrqoIndex ?? at
      // A form posted back to the same URL: replace instead of stacking.
      const replace = options.replace || inPlace
      // (In the place of an overlay's entry that could not be left: Back goes past the page's own under it.)
      if (replace)
        history.replaceState(
          {
            fyrqo: 1,
            fyrqoIndex: at,
            fyrqoLayer: here.fyrqoLayer,
            fyrqoUnder: here.fyrqoUnder,
          },
          '',
          final,
        )
      else history.pushState({ fyrqo: 1, fyrqoIndex: at + 1 }, '', final)
      shared.still = false
    }
    noteFocus()
    note()
    at = entry().fyrqoIndex ?? at
    current = pageUrl()
    const run = (): void => {
      if (signal.aborted) return
      // What is open over the page is done with, unless the app loads its page again or a form was refused on it.
      const stays = same && (options.form || options.type === 'code') && !loaded.res.redirected
      swap(next, same, !stays)
      shared.answered = loaded.at
      // For the stores in use, before an island of the new page starts. (Another version's can be of another shape.)
      if (!other) emit('state', null)
      swapHooks()?.apply(next)
    }
    const doc = document as Document & { startViewTransition?: (fn: () => void) => ViewTransition }
    const animate =
      config.viewTransition !== false &&
      !options.pop?.uaTransition &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches
    const t = animate && doc.startViewTransition?.(run)
    if (t) {
      // A newer navigation may skip this animation: expected, not an error.
      t.ready.catch(() => {})
      t.finished.catch(() => {})
      // The page changes in the frame the animation begins with. Without a frame (the window is covered, the graphics
      // process is busy) that would be never: then it changes now, and is there when the browser draws again.
      const late = setTimeout(() => t.skipTransition(), NAV_FRAME_TIMEOUT)
      await t.updateCallbackDone
      clearTimeout(late)
    } else {
      run()
      // The page is here: nothing says any more that it is on its way.
      stopTimers()
      // Custom elements that are new to the page draw themselves right after this. The place is looked for in the
      // frame that shows them all, before it is painted: earlier, what they add above it would push it down. (A form
      // that was refused stays where it is.)
      if (!inPlace) await frame()
    }
    if (signal.aborted) return
    const place = scroll(final, options.pop?.state?.fyrqoScroll, options.keepScroll || inPlace)
    if (inPlace) {
      // The reading position and the focus (the field, the button) stay, unless the answer marks where to
      // look: the first field it calls invalid, or else an `autofocus` it did not have before. The field of a
      // component library has the mark in its shadow root, once it is drawn: a moment later.
      await new Promise((drawn) => setTimeout(drawn))
      if (signal.aborted) return
      const auto = find('[autofocus]')
      placeFocus(
        deep(document).find((el) => el.matches('[aria-invalid=true]')) ?? (auto !== had && auto),
        false,
      )
    } else if (!options.keepScroll) {
      // Tab goes on from there: from what had the focus when the page was left, or from the place the link names. The
      // start of the page would take a visitor who reads further down back to its top.
      const last = options.pop && focused.get(at)?.()
      const top = options.pop && scrollY ? [] : ['[autofocus]', 'main h1', 'h1', 'main']
      void [last, place, ...top.map(find)].some((el) => placeFocus(el, true))
    }
    announce()
    finish()
    // Where it ended: after a redirect that is not where it was asked to go.
    const done = { ...nav, to: final }
    for (const fn of [...shared.after]) {
      try {
        fn(done)
      } catch (error) {
        emit('navigate-error', { ...done, error })
      }
    }
    emit('navigate-end', { ...done, status })
  } catch (error) {
    if (signal.aborted) return
    if (typeof __FYRQO_CSS_SPLIT__ !== 'undefined' && __FYRQO_CSS_SPLIT__) settleSheets(true)
    shared.error.value = error
    // A form that got no answer stays as it is. A page that could not be put in whole does not.
    if ((emit('navigate-error', { ...nav, error }) && !options.form) || arrived)
      browse((arrived ?? to).href)
    else if (!signal.aborted) finish()
  } finally {
    if (controller === ctl) controller = undefined
  }
}

shared.go = go
shared.drop = () => {
  for (const key of prefetched.keys()) drop(key)
}

/* ---------------------------------------------------------------- events */

function linkTarget(e: Event | Element, ahead = false): URL | null {
  const skip = ahead ? '[data-reload],[data-no-prefetch]' : '[data-reload]'
  // Composed clicks originate inside the shadow root. A host can still opt out.
  let a: HTMLAnchorElement | undefined
  for (const node of e instanceof Element ? [e] : e.composedPath()) {
    if (!(node instanceof Element)) continue
    if (e instanceof Element ? node.closest(skip) : node.matches(skip)) return null
    if (!a && node instanceof HTMLAnchorElement && node.hasAttribute('href')) a = node
  }
  if (!a || a.hasAttribute('download') || (a.target && a.target !== '_self')) return null
  const url = new URL(a.href, location.href)
  const key = keyOf(url)
  // Files (images, PDFs, feeds) load natively. (Ahead, not the page that is open, nor the one that is on its way.)
  return url.origin !== location.origin ||
    files.has(key) ||
    /\.(?!html?$)\w+$/.test(url.pathname) ||
    (ahead && [current, shared.to.value].some((to) => to && keyOf(to) === key))
    ? null
    : url
}

// The outlet a page is swapped into is a custom element like any other: defined, so it matches `:defined` (code that
// waits for every element of the page, and the common `:not(:defined) { visibility: hidden }`, would wait forever).
if (!customElements.get('fyrqo-outlet'))
  customElements.define('fyrqo-outlet', class extends HTMLElement {})

// On `window`, after every handler on the page (islands' delegated ones on `document` included): a link an island
// handles itself (`preventDefault()`) is left alone.
addEventListener('click', (e: MouseEvent) => {
  if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
  const url = linkTarget(e)
  if (!url) return
  if (keyOf(url) === keyOf(pageUrl()) && url.href.includes('#')) {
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
  void go(url.href, { type: 'link', replace: url.href === location.href })
})

/** What each form sent last. */
const lastSent = new WeakMap<HTMLFormElement, Sent>()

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

addEventListener('submit', (e) => {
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
    (submitter && attr(submitter, `form${name}`)) ?? attr(form, name) ?? ''
  const keyword = (name: string) => read(name).toLowerCase()
  const method = keyword('method')
  const target = keyword('target')
  if (method === 'dialog' || (target && target !== '_self')) return
  // An empty or missing action is the page itself; any other is read against the document's base URL.
  const action = new URL(read('action') || location.href, document.baseURI)
  if (action.origin !== location.origin) return
  const enctype = keyword('enctype')
  // text/plain: left to the browser, whose encoding a fetch can't reproduce.
  if (enctype === 'text/plain') return
  const data = new FormData(form, submitter)
  e.preventDefault()
  // HTML treats unknown methods as GET. Only POST reaches the submission path.
  if (method !== 'post') {
    action.search = pairs(data).toString()
    void go(action.href, { type: 'form' })
    return
  }
  const last = lastSent.get(form)
  // A second click while the first submission is on its way sends nothing.
  if (last?.busy) return
  // A post can change the session (signing in or out): pages fetched before it, and until its answer, may be stale.
  shared.drop?.()
  const text = enctype === 'multipart/form-data' ? null : pairs(data)
  // Of a file, what tells it from another one: its bytes are not read here. (No file is an empty one, made just now.)
  const fields = JSON.stringify([action, enctype, ...data], (_, value) =>
    value.name == null ? value : [value.name, value.size, value.size && value.lastModified],
  )
  const sent: Sent =
    last?.fields === fields
      ? last
      : {
          request: new Request(action, {
            method: 'POST',
            body: text ?? data,
            headers: {
              ...HEADERS,
              // One key per submission: a server that keeps them (`export const idempotent`) runs a retried one once.
              // (Pages over plain http, on a network address, have no `crypto.randomUUID`.)
              'idempotency-key': `"${crypto.getRandomValues(new Uint32Array(4)).join('-')}"`,
              // As a form sends it: a request adds a charset to its own.
              ...(text && { 'content-type': 'application/x-www-form-urlencoded' }),
            },
          }),
          fields,
          text,
        }
  lastSent.set(form, sent)
  sent.busy = true
  const done = go(action.href, { type: 'form', form: sent })
  // A form that got no answer is marked until it is sent again (a start clears the error), for the page to say so.
  // (An answer empties `fields`: a page that fails after it is not about the form.)
  const mark = () => form.toggleAttribute('data-nav-error', !!(shared.error.value && sent.fields))
  mark()
  void done.finally(() => {
    sent.busy = false
    mark()
  })
})

addEventListener('popstate', (e: PopStateEvent) => {
  const state: HistoryState | null = e.state
  const ours = closeLayers(state)
  const url = pageUrl()
  const same = keyOf(url) === keyOf(current)
  if (same) {
    current = url
    if (pendingPop && controller) {
      controller.abort()
      finish()
    }
  }
  if (ours || same) {
    // Another entry of the page on screen (an overlay's, a #hash, the way back from a refused step, or the
    // router's own step out of an overlay's entry).
    at = state?.fyrqoIndex ?? at
    // (The visitor can have scrolled since the overlay opened.)
    if (ours) saveScroll()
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
  if (history.state) return
  current = pageUrl()
  noteEntry({ fyrqo: 1, fyrqoIndex: ++at })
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
      !(dialog || el.matches?.('[popover]:not([popover=manual])')) ||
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
  noted = performance.now()
  if (!controller) saveScroll()
}
let noted = 0
let rest: ReturnType<typeof setTimeout> | undefined
// Each small step of a wheel ends in a `scrollend` of its own, and Safari refuses more than 100 changes of the history
// in 10 seconds. (Before 26.2 it has no such event.)
addEventListener(
  'onscrollend' in window ? 'scrollend' : 'scroll',
  () => {
    clearTimeout(rest)
    rest = setTimeout(noteScroll, noted + 150 - performance.now())
  },
  { passive: true },
)
// Leaving the document for good: the last position is written. Not when the page goes into the back/forward cache
// (`persisted`): it comes back as it was, scroll included, and Chrome evicts a page that writes history while it is
// put away (Lighthouse: "Page prevented back/forward cache restoration").
addEventListener('pagehide', (e: PageTransitionEvent) => e.persisted || noteScroll())
// The position owed is tried again each time the page grows (`growing`), and given up once the visitor scrolls themselves.
for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'])
  addEventListener(type, () => owe(undefined), { capture: true, passive: true })

// Restored from the back/forward cache: nothing is loading any more. What it shows of a session that is over is not for
// the next visitor.
addEventListener('pageshow', (e: PageTransitionEvent) => {
  if (!e.persisted) return
  if (over) location.reload()
  else if (shared.state.value !== 'idle') finish()
})

/* ---------------------------------------------------------------- prefetch */

const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
  ?.saveData
if (maxPages && maxBytes && config.prefetch !== 'none' && !saveData) {
  const intent = (e: Event): void => {
    if (placing) return
    clearTimeout(pointed)
    const url = linkTarget(e, true)
    if (url) pointed = setTimeout(prefetch, e.type === 'pointerover' ? 60 : 0, url)
  }
  for (const event of ['pointerover', 'touchstart', 'focusin'])
    document.addEventListener(event, intent, { passive: true })
  if (config.prefetch === 'viewport') {
    const seen = new WeakSet<Element>()
    const io = new IntersectionObserver((entries) => {
      for (const { isIntersecting, target } of entries)
        if (isIntersecting) {
          io.unobserve(target)
          const url = linkTarget(target, true)
          if (url) prefetch(url)
        }
    })
    const watch = (): void => {
      for (const a of document.querySelectorAll('a[href]'))
        if (!seen.has(a)) {
          seen.add(a)
          io.observe(a)
        }
    }
    watch()
    document.addEventListener('fyrqo:navigate-end', watch)
  }
}

// What the server sent, before the visitor changes anything: its nodes, forms, disclosures and dialogs.
begin()
history.scrollRestoration = 'manual'
noteEntry({ ...entry(), fyrqo: 1, fyrqoIndex: at })
// Loaded again (a reload, or Back from another site): the entry says where the visitor was, and the browser
// does not restore it, having been told not to.
scroll(current, entry().fyrqoScroll, true)
