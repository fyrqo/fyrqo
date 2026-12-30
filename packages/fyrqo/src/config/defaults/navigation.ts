// Client navigation
export const NAV_PREFETCH = 'hover' as const
export const NAV_VIEW_TRANSITION = true
/** Milliseconds before `<html data-nav>` is set, so quick navigations never flash a loader. */
export const NAV_SHOW_AFTER = 120
/**
 * Milliseconds before a `+loading` page takes the place of the page on screen. One that goes again after a moment is a
 * flicker, so the page stays until the next one is really slow.
 */
export const NAV_LOADING_AFTER = 500
/** Milliseconds a prefetched page stays fresh. */
export const NAV_PREFETCH_TTL = 30_000
/** Milliseconds without headers or another page chunk before navigation falls back. A posted form has no such limit. */
export const NAV_FETCH_TIMEOUT = 30_000
/** Prefetched pages the client router holds at once: past it, the oldest go first. */
export const NAV_PREFETCH_MAX_ENTRIES = 32
/** Bytes of prefetched HTML the client router holds at once (two a character, as the browser keeps text). */
export const NAV_PREFETCH_MAX_BYTES = 8_000_000
/** Pages for which the client router remembers what had the focus, for Back and Forward: the oldest go first. */
export const NAV_FOCUS_MAX_ENTRIES = 50
/** Milliseconds a step out of the history entry of an overlay that was closed may take before it counts as lost. */
export const NAV_STEP_TIMEOUT = 1000
/** Milliseconds the client router waits for the frame its animation begins with before the page changes without it. */
export const NAV_FRAME_TIMEOUT = 500
/**
 * Milliseconds the client router waits for the next page's new stylesheets (`css.split`) before it swaps anyway: a
 * sheet that is slow or fails never holds a navigation for longer.
 */
export const NAV_CSS_TIMEOUT = 3000

/** On the client router's and the locale switch's page fetches: an in-place navigation, not a document load. */
export const NAV_HEADER = 'x-fyrqo-nav'
