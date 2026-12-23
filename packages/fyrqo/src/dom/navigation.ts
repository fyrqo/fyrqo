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

interface Shared {
  state: Signal<NavigationState>
  to: Signal<URL | null>
  progress: Signal<number>
  error: Signal<unknown>
  before: Set<Guard>
  after: Set<(nav: Navigation) => void>
  layers: (() => void)[]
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
  const depth = shared.layers.length + 1
  let pushed = false
  const push = () => {
    pushed = true
    const state: { fyrqoIndex?: number } | null = history.state
    // One entry further than the page's: the client router counts entries to walk back over a refused step.
    history.pushState({ ...state, fyrqoLayer: depth, fyrqoIndex: (state?.fyrqoIndex ?? 0) + 1 }, '')
  }
  // A layer that just closed is still stepping back (a menu item that opens a dialog): pushing
  // now would put this entry below where that step lands, and the step would close this layer.
  if (shared.stepping) shared.held.push(push)
  else push()
  shared.layers.push(onBack)
  let open = true
  return () => {
    if (!open) return
    open = false
    const i = shared.layers.indexOf(onBack)
    if (i === -1) return
    shared.layers.splice(i, 1)
    if (!pushed) {
      shared.held.splice(shared.held.indexOf(push), 1)
      return
    }
    // Step back over our entry, quietly: `closeLayers` sees nothing left to close.
    if ((history.state as { fyrqoLayer?: number } | null)?.fyrqoLayer === depth) {
      shared.stepping++
      history.back()
    }
  }
}

/** Closes layers above the history entry we arrived at. Returns true if any were closed. */
export function closeLayers(state: unknown): boolean {
  // Our own step back arrived: stay, and give layers opened meanwhile their entries.
  if (shared.stepping) {
    shared.stepping--
    if (!shared.stepping) for (const push of shared.held.splice(0)) push()
    return true
  }
  const depth = (state as { fyrqoLayer?: number } | null)?.fyrqoLayer ?? 0
  let closed = false
  while (shared.layers.length > depth) {
    closed = true
    ;(shared.layers.pop() as () => void)()
  }
  return closed
}

if (typeof window !== 'undefined' && !(window as { __fyrqoLayers?: 1 }).__fyrqoLayers) {
  ;(window as { __fyrqoLayers?: 1 }).__fyrqoLayers = 1
  // Document mode: the router (when present) calls closeLayers itself, first.
  addEventListener('popstate', (e) => {
    if (!shared.go) closeLayers((e as PopStateEvent).state)
  })
}
