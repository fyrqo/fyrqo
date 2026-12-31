/**
 * Island loader, inlined into pages that contain islands (about 1.8 KB with Brotli).
 *
 * Each `<fyrqo-island>` names its client chunk (`data-c`), component export (`data-e`),
 * serialized props (`data-p`) and strategy (`data-s`): `load`, `idle`, `visible` (default) or
 * `interaction`; on a translated page, its catalog chunk (`data-l`) too. Intent (pointer over,
 * focus, touch) starts loading early. The island then adopts its server HTML (hydration). Events
 * that arrive before the island is live are captured and replayed on the same element afterwards.
 */

import {
  ISLAND_IDLE_FALLBACK,
  ISLAND_IDLE_TIMEOUT,
  ISLAND_SUBMIT_TIMEOUT,
  ISLAND_VISIBLE_MARGIN,
} from '#config/defaults'
import type { IslandState } from './index.ts'
import './press.ts'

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
  /** The browser got a press that waited: what waits with it is not done when the code still comes. */
  given?: boolean
}
/** (On the element, where the client router finds it too: an island that has not started has no state yet.) */
interface Island extends HTMLElement {
  $$live?: Connection | undefined
}
declare const __FYRQO_ISLAND_LIFECYCLE__: boolean | undefined
// Test the build flag directly so Bun removes each call and the reporter from the default loader.

function state(island: HTMLElement, state: IslandState): void {
  island.dataset.fyrqoState = state
  island.dispatchEvent(new CustomEvent('fyrqo:island-state', { bubbles: true, detail: { state } }))
}

const ISLAND = 'fyrqo-island'
const current = (host: Island, entry: Connection) => host.isConnected && host.$$live === entry

/** Hydrates a connected island when the browser is idle, and in any case within ISLAND_IDLE_TIMEOUT. */
const idle = (island: Island): void => {
  const entry = island.$$live
  const fn = () => entry && current(island, entry) && hydrate(island, entry)
  const asked = window.requestIdleCallback?.(fn)
  // Idle callbacks can wait without end (a busy machine, a hidden tab): the timer bounds them.
  // `hydrate` runs once, so whichever comes second does nothing.
  setTimeout(fn, asked == null ? ISLAND_IDLE_FALLBACK : ISLAND_IDLE_TIMEOUT)
}

function hydrate(island: Island, entry: Connection): Promise<void> {
  if (!entry.loading) {
    const { c, e, p: props, l, u } = island.dataset
    // `data-l`: the island's catalog chunk for the page's locale (`fyrqo/i18n`), loaded alongside.
    entry.loading = Promise.all([import(c as string), l && import(l)]).then(
      async ([mod]: [IslandModule, unknown]) => {
        // The code of an island and its start are tasks of their own: input and frames come between. (Not by
        // `scheduler.yield()`: after an idle callback it waits until the page has nothing else to do.)
        await new Promise<void>((done) => setTimeout(done))
        // Removed while its module loaded (or removed and put back, with a load of its own since):
        // nothing to mount here.
        if (!current(island, entry)) return
        const component = mod[`__fi_${e}`] as (props: unknown) => unknown
        const parsed: { url?: string | URL } = JSON.parse(props || '{}')
        // `data-u`: `url` is a real URL here too. A client-only page (`ssr = false`, no value) has the page's, and renders.
        if (u != null) parsed.url = new URL(parsed.url ?? location.href)
        entry.dispose = (u === '' ? mod.__fr : mod.__fh)(() => component(parsed), island)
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

/** `el` and the elements around it, up to `root`. */
const chain = (el: Element | null, root: Node): Element[] =>
  el && el !== root ? [el, ...chain(el.parentElement, root)] : []

const say = (el: Element): string => (el.getAttribute('aria-label') || el.textContent).trim()
/** The text of an element without numbers: they may change, as in `Cart (2)`. */
const words = (el: Element): string => say(el).replace(/[\p{N}\s]+/gu, '')

/**
 * Remembers the element of an early event. Mounting can change the island (a saved cart, a newer list): it puts other
 * texts into the same elements, or draws all of them again. A press then goes to the one element with the same `id`,
 * name and label, in the same row if there are rows, or to none. `named`: what was pressed inside `el` has a label.
 */
function remember(
  el: Element,
  island: Element,
  press: boolean,
  named?: unknown,
): () => Element | undefined {
  const root = el.getRootNode()
  const inside = root instanceof ShadowRoot
  const all = inside ? root : island
  // A press on an icon is meant for its button.
  const pressed = press && (named ? el : chain(el, all).find((x) => say(x) || 'value' in x))
  // The custom element around it has to be the same too.
  const outer = inside && remember(root.host, island, press, named || pressed)
  const own = pressed || el
  const like = (key: (x: Element) => string, text: string, root: ParentNode): Element[] =>
    [...root.querySelectorAll(own.localName)].filter((x) => key(x) === text)
  const label = words(own)
  const twins = like(words, label, all)
  const row = chain(own, all).findIndex(
    (x) =>
      (x.matches('li,tr') && words(x) !== label) ||
      twins.some((twin) => !twin.contains(own) && x.parentNode?.contains(twin)),
  )
  // In a row all of its text counts, also the numbers. (Without one the last part is the same for all.)
  const key = (x: Element): string =>
    x.id + x.getAttribute('name') + (row < 0 ? words : say)(x) + chain(x, all)[row]?.textContent
  const was = key(own)
  return () => {
    const host = outer ? outer() : island
    const now = outer ? host?.shadowRoot : island
    if (!now) return host
    const found = like(key, was, now)
    // What was typed stays in its field.
    return (pressed ? found.includes(own) : now.contains(el)) ? el : found[1] ? undefined : found[0]
  }
}

const INTENT = ['pointerover', 'touchstart']
/**
 * What each field said last: one event tells all that was typed. A custom element around a field that spoke has `null`.
 * And the last press of each button that sends a form, which is sent once, however often that was pressed.
 */
const last = new WeakMap<EventTarget | Event, Event | null>()

function capture(e: Event & { submitter?: HTMLButtonElement | null }): void {
  const { target, type } = e
  const path = e.composedPath()
  // What was pressed. For an event from inside a custom element (an open shadow root), `target` is that element.
  const [part] = path
  if (!(target instanceof Element && part instanceof Element)) return
  const island = target.closest<Island>(ISLAND)
  const entry = island?.$$live
  if (!island || !entry || entry.dispose !== undefined) return
  const click = type === 'click'
  // Let the browser edit text, drive focus and activate plain links even if the import never arrives.
  if (
    target === island ||
    INTENT.includes(type) ||
    (click && path.some((x) => x instanceof Element && x.matches('a[href]')))
  ) {
    hydrate(island, entry)
    return
  }
  const typed = type === 'input' || type === 'change'
  // A custom element hears at once what is typed in it, or it would draw its field without the text.
  const told = typed && target.localName.includes('-')
  if (told) {
    // Its own event after that of a field in it says nothing new.
    if (part === target && last.get(target) === null) return
    last.set(target, null)
  } else {
    // Keep native editing and focus traversal, then deliver the key to the mounted handler once.
    if (type !== 'keydown') e.preventDefault()
    if (type !== 'focusin') e.stopPropagation()
  }
  // What sends a form. (A button outside of the island can send one in it.)
  const button = click
    ? part.closest<HTMLButtonElement>('[type=submit],button:not([type])')
    : e.submitter
  const form = click ? button?.form : type === 'submit' ? part : null
  // Of a field or such a button only the last event is told, and of anything else each one.
  const key = typed ? part : form ? button || form : e
  last.set(key, e)
  // A synchronous loading listener can replace the control. Remember it and its value first.
  const find = remember(part, island, click)
  const value = 'value' in part && part.value
  // A closed shadow root hides its field, and its element has not read it yet.
  const hidden = told && part === target && e.isTrusted
  const found = hydrate(island, entry).then(find, () => undefined)
  /** The event once more, on `to`. While the code is not there, the browser gets one that sends a form with an address. */
  const replay = (to?: Element): void => {
    if (!current(island, entry) || entry.given) return
    // (An address without a path, as in `action="#"`, is for a form that only a script sends.)
    if (!entry.dispose && form?.matches('[action*="/"],[method=post]')) {
      entry.given = true
      entry.dispose = island.ariaBusy = null
      to = part
    } else if (last.get(key) !== e) return
    if (!to) return
    if (type === 'submit')
      (to as HTMLFormElement).requestSubmit(button?.form === to ? button : null)
    else if (type === 'focusin') {
      if (document.activeElement === document.body) (to as HTMLElement).focus()
    } else {
      // (The same field has it, with the cursor in its place and what an input method has not finished.)
      if (typed && !hidden && 'value' in to && to.value !== value) to.value = value
      to.dispatchEvent(new (e.constructor as typeof Event)(typed ? 'input' : type, e))
      // A text field says `change` when it is left.
      if (typed && !('inputType' in e && to.matches(':focus')))
        to.dispatchEvent(new Event('change', { bubbles: true }))
    }
  }
  if (click || type === 'submit') {
    island.ariaBusy = 'true'
    setTimeout(replay, ISLAND_SUBMIT_TIMEOUT)
  }
  // What was typed comes first: a press may use it.
  ;(typed ? found : found.then()).then((to) => {
    island.ariaBusy = null
    replay(to)
  })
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
        const island = entry.target.parentElement?.closest<Island>(ISLAND)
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
      declare $$live?: Connection | undefined
      connectedCallback(): void {
        if (this.$$live) return
        const entry: Connection = {}
        this.$$live = entry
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
          const entry = this.$$live
          this.$$live = undefined
          if (typeof __FYRQO_ISLAND_LIFECYCLE__ !== 'undefined' && __FYRQO_ISLAND_LIFECYCLE__)
            delete this.dataset.fyrqoState
          entry?.dispose?.()
        })
      }
    },
  )
}
