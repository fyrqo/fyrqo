/**
 * Island loader, inlined into pages that contain islands (about 1 KB with Brotli).
 *
 * Each `<fyrqo-island>` names its client chunk (`data-c`), component export (`data-e`),
 * serialized props (`data-p`) and strategy (`data-s`): `load`, `idle`, `visible` (default) or
 * `interaction`; on a translated page, its catalog chunk (`data-l`) too. Intent (pointer over,
 * focus, touch) starts loading early. The island then adopts its server HTML (hydration). Events
 * that arrive before the island is live are captured and replayed on the same element afterwards.
 */

import { ISLAND_IDLE_FALLBACK, ISLAND_IDLE_TIMEOUT, ISLAND_VISIBLE_MARGIN } from '#config/defaults'
import type { IslandState } from './index.ts'

type Mount = (fn: () => unknown, el: Element) => () => void

interface IslandModule {
  /** Adopts the server HTML (falling back to a render if it does not match). */
  __fh: Mount
  /** Renders from scratch: client-only pages, whose server HTML is only a fallback. */
  __fr: Mount
  [exportName: string]: unknown
}

// Each real connection owns its timers, import, replay queue and eventual cleanup.
interface Connection {
  loading?: Promise<void>
  /** Once settled, let events through. A failed island keeps its native HTML and has no disposer. */
  dispose?: (() => void) | null
}
const active = new WeakMap<Element, Connection>()
declare const __FYRQO_ISLAND_LIFECYCLE__: boolean | undefined
// Test the build flag directly so Bun removes each call and the reporter from the default loader.

function state(island: HTMLElement, state: IslandState): void {
  island.dataset.fyrqoState = state
  island.dispatchEvent(new CustomEvent('fyrqo:island-state', { bubbles: true, detail: { state } }))
}

const ISLAND = 'fyrqo-island'
const current = (host: Element, entry: Connection) => host.isConnected && active.get(host) === entry

/** Hydrates a connected island when the browser is idle, and in any case within ISLAND_IDLE_TIMEOUT. */
const idle = (island: HTMLElement): void => {
  const entry = active.get(island)
  const fn = () => entry && current(island, entry) && hydrate(island, entry)
  const ric = 'requestIdleCallback' in window
  if (ric) requestIdleCallback(fn, { timeout: ISLAND_IDLE_TIMEOUT })
  // Idle callbacks can wait without end (a busy machine, a hidden tab): the timer bounds them.
  // `hydrate` runs once, so whichever comes second does nothing.
  setTimeout(fn, ric ? ISLAND_IDLE_TIMEOUT : ISLAND_IDLE_FALLBACK)
}

function hydrate(island: HTMLElement, entry: Connection): Promise<void> {
  if (!entry.loading) {
    const { c, e, p: props, l, u } = island.dataset
    // `data-l`: the island's catalog chunk for the page's locale (`fyrqo/i18n`), loaded alongside.
    entry.loading = Promise.all([import(c as string), l && import(l)]).then(
      ([mod]: [IslandModule, unknown]) => {
        // Removed while its module loaded (or removed and put back, with a load of its own since):
        // nothing to mount here.
        if (!current(island, entry)) return
        const component = mod[`__fi_${e}`] as (props: unknown) => unknown
        const parsed: Record<string, unknown> = JSON.parse(props || '{}')
        // A client-only page (`ssr = false`) gets the page URL as a real URL, and renders.
        const only = u !== undefined
        if (only) parsed.url = new URL(location.href)
        entry.dispose = (only ? mod.__fr : mod.__fh)(() => component(parsed), island)
        if (typeof __FYRQO_ISLAND_LIFECYCLE__ !== 'undefined' && __FYRQO_ISLAND_LIFECYCLE__)
          state(island, 'ready')
      },
    )
    entry.loading.catch((error: unknown) => {
      if (!current(island, entry)) return
      // Give up on this island: keep its server HTML and stop intercepting its events.
      entry.dispose = null
      if (typeof __FYRQO_ISLAND_LIFECYCLE__ !== 'undefined' && __FYRQO_ISLAND_LIFECYCLE__)
        state(island, 'error')
      console.error(error)
      island.dispatchEvent(new CustomEvent('fyrqo:island-error', { bubbles: true, detail: error }))
    })
    // A listener may synchronously trigger another action. Publish the promise first.
    if (typeof __FYRQO_ISLAND_LIFECYCLE__ !== 'undefined' && __FYRQO_ISLAND_LIFECYCLE__)
      state(island, 'loading')
  }
  return entry.loading
}

function path(root: Element, el: Element): number[] {
  const out: number[] = []
  for (let n = el; n !== root && n.parentElement; n = n.parentElement)
    out.unshift(Array.prototype.indexOf.call(n.parentElement.children, n))
  return out
}

function replay(island: HTMLElement, e: Event, p: number[], value: unknown): void {
  let target: Element | undefined = island
  for (const i of p) target = target?.children[i]
  if (!target) return
  if (value !== undefined && 'value' in target) target.value = value
  if (e.type === 'submit') (target as HTMLFormElement).requestSubmit()
  else if (e.type === 'focusin') {
    if (document.activeElement === document.body) (target as HTMLElement).focus()
  } else target.dispatchEvent(new (e.constructor as typeof Event)(e.type, e))
}

const INTENT = ['pointerover', 'touchstart']

function capture(e: Event): void {
  const { target, type } = e
  if (!(target instanceof Element)) return
  const island = target.closest<HTMLElement>(ISLAND)
  const entry = island && active.get(island)
  if (!entry || entry.dispose !== undefined) return
  // Let the browser edit text, drive focus and activate plain links even if the import never arrives.
  if (INTENT.includes(type) || (type === 'click' && target.closest('a[href]'))) {
    hydrate(island, entry)
    return
  }
  if (type === 'click' || type === 'submit') e.preventDefault()
  // Keep native editing and focus traversal, then deliver the key to the mounted handler once.
  if (type !== 'focusin') e.stopPropagation()
  // A synchronous loading listener can replace the control. Capture its path and value first.
  const p = path(island, target)
  const value =
    (type === 'input' || type === 'change') && 'value' in target ? target.value : undefined
  hydrate(island, entry).then(
    () => current(island, entry) && replay(island, e, p, value),
    () => {},
  )
}

// Once per document. A page morphed into the next one can be handed this script a second time (a host
// that adds a script of its own before it moves it): a second copy would listen again with an empty record
// of what is live, and hydrate islands that already are, each one drawing into the same elements.
if (!customElements.get(ISLAND)) {
  for (const type of ['click', 'input', 'change', 'submit', 'focusin', 'keydown', ...INTENT])
    document.addEventListener(type, capture, true)

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        // No box at all (`display: none`, such as a custom element hidden until it is defined, which
        // only the island defines): it can never intersect, so it hydrates when idle instead.
        if (!entry.isIntersecting && entry.target.getClientRects().length) continue
        const island = entry.target.parentElement?.closest<HTMLElement>(ISLAND)
        if (!island || island.dataset.s === 'interaction') continue
        unobserve(island)
        idle(island)
      }
    },
    { rootMargin: ISLAND_VISIBLE_MARGIN },
  )

  function unobserve(island: Element): void {
    for (const child of island.children) observer.unobserve(child)
  }

  customElements.define(
    ISLAND,
    class extends HTMLElement {
      connectedCallback(): void {
        if (active.has(this)) return
        const entry: Connection = {}
        active.set(this, entry)
        if (typeof __FYRQO_ISLAND_LIFECYCLE__ !== 'undefined' && __FYRQO_ISLAND_LIFECYCLE__)
          state(this, 'waiting')
        const strategy = this.dataset.s
        if (strategy === 'load') hydrate(this, entry)
        else if (strategy === 'idle') idle(this)
        else if (strategy !== 'interaction') {
          // An island is `display: contents` and has no box of its own: watch what it rendered.
          if (this.children.length === 0) idle(this)
          else for (const child of this.children) observer.observe(child)
        }
      }
      disconnectedCallback(): void {
        // Removed for good (not just moved): dispose its effects, guards and listeners.
        queueMicrotask(() => {
          if (this.isConnected) return
          unobserve(this)
          const entry = active.get(this)
          active.delete(this)
          if (typeof __FYRQO_ISLAND_LIFECYCLE__ !== 'undefined' && __FYRQO_ISLAND_LIFECYCLE__)
            delete this.dataset.fyrqoState
          entry?.dispose?.()
        })
      }
    },
  )
}
