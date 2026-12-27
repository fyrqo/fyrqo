/**
 * Navigation state, shared by the client router and any island (`fyrqo/navigation`).
 *
 * Works in both navigation modes:
 *   - `client`: the router fills in the state and calls the hooks;
 *   - `document` (default): `navigate()` falls back to normal page loads, and `historyLayer()`
 *     still makes the back button close overlays.
 */
import { NAV_STEP_TIMEOUT } from '#config/defaults-navigation'
import { NAVIGATION_KEY, PAGE_FILE_KEY } from '#config/keys'
import { dropPrefetched } from '#config/prefetched'
import { getOwner, onCleanup, type ReadonlySignal, Signal } from '#core'
import { leave } from './leave.ts'

export { dropPrefetched }

export type NavigationState = 'idle' | 'loading' | 'submitting'

export interface NavigateOptions {
  /** Replace the current history entry instead of adding one. */
  replace?: boolean
  /** Keep the scroll position. Default: scroll to the top (or to the URL's #hash). */
  keepScroll?: boolean
}

export interface Navigation {
  from: URL
  /** Where it goes. Once it has ended (`afterNavigate`, `fyrqo:navigate-end`): where it arrived, redirects followed. */
  to: URL
  /** What started it: a link, a form, back/forward, or `navigate()`. */
  type: 'link' | 'form' | 'pop' | 'code'
  /** Stops this navigation. Same as returning `false` from a `beforeNavigate` guard. */
  cancel: () => void
}

export type Guard = (nav: Navigation) => unknown

/** What we keep in a history entry, next to what the app keeps there. */
export interface Entry {
  /** Where the entry is in history, counted from the first one this document was given. */
  fyrqoIndex?: number
  /** How many entries of overlays lie on the page's own, this one included. */
  fyrqoLayer?: number
  /**
   * Addresses, by the `fyrqoLayer` of the entry they belong to: those of the entries under this one, from when it was
   * added on them. For this one itself, if it was given that of an overlay: the one it had, and that one behind it.
   */
  fyrqoUnder?: Record<number, string>
}

declare const __FYRQO_BROWSER__: true | undefined
/** Set by the build for a host that opens pages by file name (`Adapter.pageFiles`). */
declare const __FYRQO_PAGE_FILES__: boolean | undefined

interface Layer {
  onBack: () => void
  /** The `fyrqoLayer` of its entry; 0 until it has one. */
  at: number
}

interface Shared {
  state: Signal<NavigationState>
  to: Signal<URL | null>
  progress: Signal<number>
  error: Signal<unknown>
  before: Set<Guard>
  after: Set<(nav: Navigation) => void>
  /** The open overlays, the last one opened at the end. */
  layers: Layer[]
  /** What the current entry keeps, and its address. (At the last look, where the browser does not tell of changes.) */
  entry?: Entry | null
  href?: string
  /** `history.length` when an overlay was last given an entry. */
  length?: number
  /** No step back on this page any more: the browser is leaving it, or a step was lost. */
  still?: boolean
  /** Our own step back over the entry of a closed overlay, until it arrives (popstate is async): what gives it up. */
  stepping: ReturnType<typeof setTimeout> | 0
  /** What waits for those steps to arrive: the history entries of layers opened meanwhile, the router's next entry. */
  held: (() => void)[]
  /** Set by the client router when it is running. */
  go?: (href: string, options: NavigateOptions & { type: Navigation['type'] }) => Promise<void>
  /** Set by it as well: lets go of the pages it fetched ahead. */
  drop?: () => void
  /** Set by it: when the server answered with the page on screen (`performance.now()`). */
  answered?: number
}

const g = globalThis as { [NAVIGATION_KEY]?: Shared }

/** One shared instance, even if this module ends up in two bundles. */
g[NAVIGATION_KEY] ??= {
  state: new Signal<NavigationState>('idle'),
  to: new Signal<URL | null>(null),
  progress: new Signal(0),
  error: new Signal<unknown>(null),
  before: new Set(),
  after: new Set(),
  layers: [],
  stepping: 0,
  held: [],
}
/**
 * The navigation state the client router writes and this module's functions read.
 * @internal
 */
export const shared: Shared = g[NAVIGATION_KEY]

/** Reactive navigation state. Read it in an island and the island updates as navigation runs. */
export const navigation: {
  /** `idle`, `loading` (fetching the next page) or `submitting` (sending a form). */
  readonly state: ReadonlySignal<NavigationState>
  /** Where the current navigation is going, or `null` when idle. */
  readonly to: ReadonlySignal<URL | null>
  /** 0 to 1. Estimated while waiting, exact while the page downloads. */
  readonly progress: ReadonlySignal<number>
  /** The last navigation error, cleared by the next navigation. */
  readonly error: ReadonlySignal<unknown>
} = shared

/** Returns the navigation state; using it makes the component an island. */
export function useNavigation(): typeof navigation {
  return navigation
}

function register<T>(set: Set<T>, fn: T): () => void {
  set.add(fn)
  const off = (): void => {
    set.delete(fn)
  }
  if (getOwner()) onCleanup(off)
  return off
}

/**
 * Runs before every client navigation. Return `false` (or call `nav.cancel()`) to stop it,
 * for example to protect unsaved changes. May be async: the navigation waits, in `loading` state.
 * Removed automatically when the island that registered it goes away.
 */
export function beforeNavigate(guard: Guard): () => void {
  return register(shared.before, guard)
}

/** Runs after every client navigation has rendered. */
export function afterNavigate(fn: (nav: Navigation) => void): () => void {
  return register(shared.after, fn)
}

/** The address of a page's file, as the first script of the page knows it. In a tab of `fyrqo dev` there is none. */
function pageFile(href: string): string {
  const file: unknown = Reflect.get(globalThis, PAGE_FILE_KEY)
  return typeof file === 'function' ? String(file(href)) : href
}

/** Goes to `href`: a client navigation when the router runs, otherwise a normal page load. */
export function navigate(href: string, options: NavigateOptions = {}): Promise<void> {
  if (shared.go) return shared.go(href, { ...options, type: 'code' })
  if (typeof __FYRQO_PAGE_FILES__ !== 'undefined' && __FYRQO_PAGE_FILES__) href = pageFile(href)
  if (options.replace) location.replace(href)
  else location.assign(href)
  return Promise.resolve()
}

/** Reloads the current page's data and HTML, keeping scroll and island state. */
export async function refresh(): Promise<void> {
  // (`location.reload()` alone would send a form again when the page is the answer to one.)
  if (!shared.go) return leave(location.href)
  dropPrefetched()
  return navigate(location.href, { replace: true, keepScroll: true })
}

/**
 * Gives an open overlay (dialog, menu, sheet) its own history entry, so the back button
 * (Android back, iOS swipe, browser back) closes it instead of leaving the page.
 * Call when it opens; call the returned function when it closes some other way.
 */
export function historyLayer(onBack: () => void): () => void {
  const layer: Layer = { onBack, at: 0 }
  const push = () => {
    // The entry on top can be that of an overlay which is closed: this one takes it over.
    const free = level(shared.entry) > top() && history.length === shared.length
    if (!free) {
      const state: Entry | null = history.state
      const on = level(state)
      // One entry further than the page's: the client router counts entries to walk back over a refused step.
      history.pushState(
        {
          ...state,
          fyrqoLayer: on + 1,
          fyrqoIndex: index(state) + 1,
          fyrqoUnder: { ...state?.fyrqoUnder, [on]: location.href },
        },
        '',
      )
      shared.length = history.length
    }
    note(free)
    layer.at = level(shared.entry)
  }
  // A layer that just closed is still stepping back (a menu item that opens a dialog): pushing
  // now would put this entry below where that step lands, and the step would close this layer.
  if (shared.stepping) shared.held.push(push)
  else push()
  shared.layers.push(layer)
  return () => {
    const i = shared.layers.indexOf(layer)
    if (i === -1) return
    shared.layers.splice(i, 1)
    // A turn after the next frame: by then the app has been told (`toggle`, and `close`, which comes with that frame in
    // Chrome, and after it in Firefox and Safari when the page is busy) and may have written to the address or opened
    // the next overlay, and the browser follows the link that was pressed.
    if (layer.at) requestAnimationFrame(() => setTimeout(settle))
    else shared.held.splice(shared.held.indexOf(push), 1)
  }
}

/** (-1 for an entry the app added itself: an overlay on it does not look like one on the first page, which is 0.) */
const index = (entry?: Entry | null): number => entry?.fyrqoIndex ?? -1
const level = (entry?: Entry | null): number => entry?.fyrqoLayer ?? 0
/** How far up the entry of an open overlay lies. */
const top = (): number => Math.max(0, ...shared.layers.map((layer) => layer.at))

/**
 * Notes what the current entry keeps. `same`: it is the one noted before, whose marks count on where the app wrote a
 * state of its own over them.
 */
export const note = (same?: Shared['stepping'] | boolean): void => {
  shared.entry = {
    ...(same && {
      fyrqoIndex: shared.entry?.fyrqoIndex,
      fyrqoLayer: shared.entry?.fyrqoLayer,
      fyrqoUnder: shared.entry?.fyrqoUnder,
    }),
    ...history.state,
  }
  shared.href = location.href
}

/**
 * Steps back over the entries on top whose overlays are closed, if nobody can tell: the page has the address of the
 * entry under them. With another one the step would bring the old one back for a moment, and the browser would say so
 * (`popstate`, `hashchange`). Then the entry stays: the next overlay takes it over, or the visitor's Back goes past it.
 * The same with a frame in the page, which goes back too: where it has gone since the overlay opened is undone (also
 * what replaced its address), and a step over an entry of its own ends in the frame.
 */
export function settle(): void {
  // (More entries than the overlay left: the app has added one.)
  note(history.length === shared.length)
  const on = level(shared.entry)
  const at = top()
  if (
    on <= at ||
    shared.stepping ||
    shared.still ||
    window.length ||
    history.length !== shared.length ||
    shared.entry?.fyrqoUnder?.[at] !== location.href
  )
    return
  // A browser does not owe the page its step (the entry on top can be another frame's, and a handler of the app's can
  // refuse a traversal): without an end to the wait, no navigation would ever finish again.
  shared.stepping = setTimeout(() => {
    shared.still = true
    arrived()
  }, NAV_STEP_TIMEOUT)
  history.go(at - on)
}

/** The step has arrived, or never will: what waited for it goes on. */
function arrived(): void {
  clearTimeout(shared.stepping)
  shared.stepping = 0
  for (const next of shared.held.splice(0)) next()
}

/** Closes the overlays whose entries lie higher than `at`: all of them without it. */
export function closeAbove(at = 0): void {
  while (top() > at) shared.layers.pop()?.onBack()
}

/**
 * What Back and Forward do to overlays, told the state of the entry arrived at. Returns true if the page stays: for
 * our own step, and for one from the entry of an overlay to one under it.
 */
export function closeLayers(state: unknown): boolean {
  const { entry: from, href = '', stepping } = shared
  const entry = state as Entry | null
  const at = level(entry)
  const was = from?.fyrqoUnder?.[at]
  // From the entry of an overlay to one under it: the page stays. That one has the address it had when the overlay
  // opened, or the one it was given below in place of that. With any other it is a new entry, of a jump to a #place in
  // the page; or the app has given it a later address (the visitor had gone back to it, and forward again); or it lies
  // further down (those the app added itself have no number to tell that by, and nor has any without the router).
  const under =
    index(from) - index(entry) === level(from) - at &&
    (was === location.href || entry?.fyrqoUnder?.[at] === was + location.href)
  // If the overlay had closed already, the visitor sees no difference. So on to where Back leads.
  const past = under && !stepping && top() <= at
  // A page has one address, and what the app keeps with it, however an overlay closes: what it was given last. (An entry
  // the app added itself has no place in the count, and gets none: the router would walk back from there.)
  if (under && (entry || href !== location.href))
    history.replaceState(
      {
        ...from,
        fyrqoLayer: at,
        fyrqoIndex: entry?.fyrqoIndex,
        fyrqoUnder: { ...entry?.fyrqoUnder, [at]: was + href },
      },
      '',
      href,
    )
  note()
  if (stepping) {
    arrived()
    // Our own step, and not a longer one of the visitor's that came before it.
    if (under) {
      settle()
      return true
    }
  }
  if (past) history.back()
  closeAbove(at)
  return under
}

// Once per page, also when this module ends up in two bundles. (`history.state` is never undefined.)
if (
  (typeof __FYRQO_BROWSER__ !== 'undefined' || typeof window !== 'undefined') &&
  shared.entry === undefined
) {
  note()
  // Document mode: the router (when present) calls closeLayers itself, first.
  addEventListener('popstate', (e) => {
    if (!shared.go) closeLayers((e as PopStateEvent).state)
  })
  // The other document is there. This page can come back from the back/forward cache.
  addEventListener('pagehide', () => {
    shared.still = false
  })
  // (Safari before 26.2 and Firefox before 147 have no `navigation`.)
  const own: { navigation?: Window['navigation'] } = window
  own.navigation?.addEventListener('navigate', (e) => {
    // The browser asks for another document (a link to another site, a file): in Chrome a step back would stop it.
    if (!e.destination.sameDocument) shared.still = true
  })
  // The address and the state the app gives the page. Once a step has arrived they cannot be read from the entry left.
  // (Our own step also leaves an entry the app adds while it is on its way: that one counts as the one before it.)
  own.navigation?.addEventListener('currententrychange', (e) => {
    if (e.navigationType !== 'traverse') note(shared.stepping || e.navigationType !== 'push')
  })
}
