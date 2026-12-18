/**
 * Island loader, inlined into pages that contain islands (about 1 KB minified).
 *
 * Each `<fyrqo-island>` names its client chunk (`data-c`), component export (`data-e`),
 * serialized props (`data-p`) and strategy (`data-s`): `load`, `idle`, `visible` (default) or
 * `interaction`; on a translated page, its catalog chunk (`data-l`) too. Intent (pointer over,
 * focus, touch) starts loading early. The island then adopts its server HTML (hydration). Events
 * that arrive before the island is live are captured and replayed on the same element afterwards.
 */

import { ISLAND_IDLE_FALLBACK, ISLAND_IDLE_TIMEOUT, ISLAND_VISIBLE_MARGIN } from '#config/defaults'

type Mount = (fn: () => unknown, el: Element) => () => void

interface IslandModule {
  /** Adopts the server HTML (falling back to a render if it does not match). */
  __fh: Mount
  /** Renders from scratch: client-only pages, whose server HTML is only a fallback. */
  __fr: Mount
  [exportName: string]: unknown
}

const pending = new WeakMap<Element, Promise<void>>()
// Once settled, let events through. A failed island keeps its native HTML and has no disposer.
const settled = new WeakMap<Element, (() => void) | null>()
const ISLAND = 'fyrqo-island'

/** Hydrates a connected island when the browser is idle, and in any case within ISLAND_IDLE_TIMEOUT. */
const idle = (island: HTMLElement): void => {
  const fn = () => island.isConnected && hydrate(island)
  const ric = 'requestIdleCallback' in window
  if (ric) requestIdleCallback(fn, { timeout: ISLAND_IDLE_TIMEOUT })
  // Idle callbacks can wait without end (a busy machine, a hidden tab): the timer bounds them.
  // `hydrate` runs once, so whichever comes second does nothing.
  setTimeout(fn, ric ? ISLAND_IDLE_TIMEOUT : ISLAND_IDLE_FALLBACK)
}

function hydrate(island: HTMLElement): Promise<void> {
  let p = pending.get(island)
  if (!p) {
    const current = () => pending.get(island) === load && island.isConnected
    const { c, e, p: props, l } = island.dataset
    // `data-l`: the island's catalog chunk for the page's locale (`fyrqo/i18n`), loaded alongside.
    const load: Promise<void> = Promise.all([import(c as string), l && import(l)]).then(
      ([mod]: [IslandModule, unknown]) => {
        // Removed while its module loaded (or removed and put back, with a load of its own since):
        // nothing to mount here.
        if (!current()) return
        const component = mod[`__fi_${e}`] as (props: unknown) => unknown
        const parsed: Record<string, unknown> = JSON.parse(props || '{}')
        // A client-only page (`ssr = false`) gets the page URL as a real URL, and renders.
        const only = island.hasAttribute('data-u')
        if (only) parsed.url = new URL(location.href)
        settled.set(
          island,
          (only ? mod.__fr : mod.__fh)(() => component(parsed), island),
        )
      },
    )
    p = load
    p.catch((error: unknown) => {
      if (!current()) return
      // Give up on this island: keep its server HTML and stop intercepting its events.
      settled.set(island, null)
      console.error(error)
      island.dispatchEvent(new CustomEvent('fyrqo:island-error', { bubbles: true, detail: error }))
    })
    pending.set(island, p)
  }
  return p
}

function path(root: Element, el: Element): number[] {
  const out: number[] = []
  for (let n: Element | null = el; n && n !== root; n = n.parentElement) {
    const parent = n.parentElement as Element
    out.unshift(Array.prototype.indexOf.call(parent.children, n))
  }
  return out
}

function at(root: Element, p: number[]): Element | null {
  let n: Element | null = root
  for (const i of p) n = n?.children[i] ?? null
  return n
}

function replay(island: HTMLElement, e: Event, p: number[], value: string | undefined): void {
  const target = at(island, p)
  if (!target || !island.isConnected) return
  if (value !== undefined && 'value' in target) (target as HTMLInputElement).value = value
  if (e.type === 'submit') (target as HTMLFormElement).requestSubmit()
  else if (e.type === 'focusin') (target as HTMLElement).focus()
  else target.dispatchEvent(new (e.constructor as typeof Event)(e.type, e))
}

const REPLAY = ['click', 'input', 'change', 'submit', 'keydown']
const INTENT = ['pointerover', 'focusin', 'touchstart']

function capture(e: Event): void {
  const target = e.target as Element | null
  const island = target?.closest?.(ISLAND) as HTMLElement | null
  if (!island || settled.has(island)) return
  const loading = hydrate(island)
  if (!REPLAY.includes(e.type) && e.type !== 'focusin') return
  if (e.type !== 'focusin') {
    e.preventDefault()
    e.stopPropagation()
  }
  const p = path(island, target as Element)
  const value =
    'value' in (target as HTMLInputElement) ? (target as HTMLInputElement).value : undefined
  loading.then(
    () => pending.get(island) === loading && replay(island, e, p, value),
    () => {},
  )
}

// Once per document. A page morphed into the next one can be handed this script a second time (a host
// that adds a script of its own before it moves it): a second copy would listen again with an empty record
// of what is live, and hydrate islands that already are, each one drawing into the same elements.
if (!customElements.get(ISLAND)) {
  for (const type of [...REPLAY, ...INTENT]) document.addEventListener(type, capture, true)

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        // No box at all (`display: none`, such as a custom element hidden until it is defined, which
        // only the island defines): it can never intersect, so it hydrates when idle instead.
        if (!entry.isIntersecting && entry.target.getClientRects().length) continue
        const island = entry.target.parentElement?.closest(ISLAND) as HTMLElement | null
        if (!island) continue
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
        const strategy = this.dataset.s
        if (strategy === 'load') hydrate(this)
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
          settled.get(this)?.()
          settled.delete(this)
          // Put back later, it hydrates again; a load still on its way mounts nothing.
          pending.delete(this)
        })
      }
    },
  )
}
