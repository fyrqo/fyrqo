/**
 * Navigation state, shared by the client router and any island (`fyrqo/navigation`).
 *
 * Works in both navigation modes:
 *   - `client`: the router fills in the state and calls the hooks;
 *   - `document` (default): `navigate()` falls back to normal page loads, and `historyLayer()`
 *     still makes the back button close overlays.
 */
import { NAVIGATION_KEY } from '#config/keys'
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
}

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
  /** What the current entry kept when we came to it or wrote it. */
  entry?: Entry | null
  /** `history.length` and the page's address when an overlay was last given an entry. */
  length?: number
  href?: string
  /** `history.back()` calls a closed layer made that have not arrived yet (popstate is async). */
  stepping: number
  /** What waits for those steps to arrive: the history entries of layers opened meanwhile, the router's next entry. */
  held: (() => void)[]
  /** Set by the client router when it is running. */
  go?: (href: string, options: NavigateOptions & { type: Navigation['type'] }) => Promise<void>
  /** Set by it as well: lets go of the pages it fetched ahead. */
  drop?: () => void
  /** Set by it: when the server answered with the page on screen (`performance.now()`). */
  answered?: number
}

const KEY = NAVIGATION_KEY
const g = globalThis as { [KEY]?: Shared }

/** One shared instance, even if this module ends up in two bundles. */
g[KEY] ??= {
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
export const shared: Shared = g[KEY]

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

/** Goes to `href`: a client navigation when the router runs, otherwise a normal page load. */
export function navigate(href: string, options: NavigateOptions = {}): Promise<void> {
  if (shared.go) return shared.go(href, { ...options, type: 'code' })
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
    const state: Entry | null = history.state
    const on = level(state)
    // The entry on top can be that of an overlay which is closed: this one takes it over. (Not where the page has
    // another address since: Back to the entry under it would take that back.)
    const free = on > top() && history.length === shared.length && location.href === shared.href
    layer.at = free ? on : on + 1
    if (free) return
    // One entry further than the page's: the client router counts entries to walk back over a refused step.
    shared.entry = { ...state, fyrqoLayer: layer.at, fyrqoIndex: index(state) + 1 }
    history.pushState(shared.entry, '')
    shared.length = history.length
    shared.href = location.href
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
    if (layer.at) settle()
    else shared.held.splice(shared.held.indexOf(push), 1)
  }
}

const index = (entry?: Entry | null): number => entry?.fyrqoIndex ?? 0
const level = (entry?: Entry | null): number => entry?.fyrqoLayer ?? 0
/** How far up the entry of an open overlay lies. */
const top = (): number => Math.max(0, ...shared.layers.map((layer) => layer.at))

/**
 * Steps back over the entries on top whose overlays are closed, quietly: `closeLayers` knows the step as ours.
 * Not on a page with a frame, which goes back too: where it has gone since the overlay opened is undone (also what
 * replaced its address), and a step over an entry of its own ends in the frame. There the entry stays: the next
 * overlay takes it over, or the visitor's Back goes past it.
 */
export function settle(): void {
  const over = level(history.state) - top()
  if (over <= 0 || shared.stepping || window.length || history.length !== shared.length) return
  shared.stepping = 1
  shared.entry = history.state
  shared.href = location.href
  history.go(-over)
}

/** Closes the overlays whose entries lie higher than `at`: all of them without it. */
export function closeAbove(at = 0): void {
  while (top() > at) shared.layers.pop()?.onBack()
}

/**
 * What Back and Forward do to overlays, told the state of the entry arrived at. Returns true if the page stays: for
 * our own step, and for one from the entry of an overlay to the one under it.
 */
export function closeLayers(state: unknown): boolean {
  const from = shared.entry
  const entry = state as Entry | null
  const at = level(entry)
  shared.entry = entry
  if (shared.stepping) {
    shared.stepping = 0
    // What the page was given while the overlay was open is the page's: its address (a filter chosen in a menu), and
    // what the app keeps with it.
    if (location.href !== shared.href) {
      shared.entry = { ...from, fyrqoLayer: at, fyrqoIndex: index(entry) }
      history.replaceState(shared.entry, '', shared.href)
    }
    // Our own step back arrived: stay, and give layers opened meanwhile their entries.
    for (const next of shared.held.splice(0)) next()
    settle()
    return true
  }
  // Back from the entry of an overlay to the one under it: the page stays, whatever address it was given since.
  // (Without a state it can be a new entry, of a jump to a #place in the page: that one has another address.)
  const under =
    level(from) - at === 1 &&
    index(from) - index(entry) === 1 &&
    (!!entry || location.href === shared.href)
  // If the overlay had closed already, the visitor sees no difference. So on to where Back leads.
  if (under && top() <= at) history.back()
  closeAbove(at)
  return under
}

if (typeof window !== 'undefined' && !(window as { __fyrqoLayers?: 1 }).__fyrqoLayers) {
  ;(window as { __fyrqoLayers?: 1 }).__fyrqoLayers = 1
  shared.entry = history.state
  // Document mode: the router (when present) calls closeLayers itself, first.
  addEventListener('popstate', (e) => {
    if (!shared.go) closeLayers((e as PopStateEvent).state)
  })
}
